import { act, renderHook } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { apiGet } from "../api/client";
import { AuthProvider, useAuth } from "./AuthContext";
import { clearSessionTokens, getAccessToken, getRefreshToken, setSessionTokens, setStoredIdentity } from "./session";
import { createTabSync, type SessionPort, type TabSync } from "./sessionSync";

let opened: TabSync[] = [];
const settle = () => new Promise((resolve) => setTimeout(resolve, 100));

/**
 * L'onglet « courant » est le vrai (`session.ts` + `client.ts`) ; les autres
 * onglets sont simulés avec leur propre stockage, sur le même canal.
 */
function fakeTab(refresh: string) {
  const state: { access: string | null; refresh: string | null; ancestors: string[] } = {
    access: "access-1",
    refresh,
    ancestors: [],
  };
  const port: SessionPort = {
    getAccess: () => state.access,
    getRefresh: () => state.refresh,
    getAncestors: () => state.ancestors,
    rotate: (tokens, replaced) => {
      state.ancestors = [...new Set([...state.ancestors, ...replaced])];
      state.access = tokens.access;
      state.refresh = tokens.refresh;
    },
    end: () => {
      state.access = null;
      state.refresh = null;
      state.ancestors = [];
    },
  };
  const sync = createTabSync(port);
  opened.push(sync);
  const rotate = (next: string) => {
    const previous = state.refresh as string;
    port.rotate({ access: `access-of-${next}`, refresh: next }, [previous]);
    sync.announceRotation(previous);
  };
  return { state, port, sync, rotate };
}

function json(status: number, body?: unknown): Response {
  return new Response(body === undefined ? null : JSON.stringify(body), { status });
}

/** API simulée avec rotation et liste noire : chaque jeton de renouvellement ne sert qu'une fois. */
function rotatingApi() {
  const used = new Set<string>();
  const valid = new Set<string>();
  const loggedOut: string[] = [];
  let count = 1;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit) => {
      if (url.endsWith("/auth/token/refresh/")) {
        const { refresh } = JSON.parse(init.body as string) as { refresh: string };
        if (used.has(refresh)) return json(401, { detail: "Jeton invalide." });
        used.add(refresh);
        count += 1;
        valid.add(`Bearer access-${count}`);
        return json(200, { access: `access-${count}`, refresh: `refresh-${count}` });
      }
      const authorization = (init.headers as Record<string, string>).Authorization;
      if (!authorization || !valid.has(authorization)) return json(401, { detail: "expiré" });
      if (url.endsWith("/auth/logout/")) {
        loggedOut.push((JSON.parse(init.body as string) as { refresh: string }).refresh);
        return new Response(null, { status: 204 });
      }
      return json(200, { ok: true });
    }),
  );
  return { used, loggedOut };
}

const identity = {
  user: {
    id: 1,
    email: "joueur@example.com",
    first_name: "Jean",
    last_name: "K.",
    is_superuser: false,
    must_change_password: false,
    preferred_theme: "classic",
  },
  club: null,
};

const wrapper = ({ children }: { children: ReactNode }) => createElement(AuthProvider, null, children);

describe("onglets dupliqués (même jeton de renouvellement)", () => {
  beforeEach(() => {
    setSessionTokens({ access: "access-1", refresh: "refresh-1" });
    setStoredIdentity(identity);
  });

  afterEach(async () => {
    await settle();
    opened.forEach((sync) => sync.close());
    opened = [];
    clearSessionTokens();
    vi.unstubAllGlobals();
  });

  it("le renouvellement fait ici est transmis à la copie de l'onglet", async () => {
    rotatingApi();
    const copy = fakeTab("refresh-1");

    await apiGet("/x/");

    await vi.waitFor(() => expect(copy.state.refresh).toBe("refresh-2"));
    expect(copy.state.access).toBe("access-2");
  });

  it("le renouvellement fait par la copie est appliqué ici, même deux fois de suite", async () => {
    const copy = fakeTab("refresh-1");

    copy.rotate("refresh-2");
    await vi.waitFor(() => expect(getRefreshToken()).toBe("refresh-2"));
    copy.rotate("refresh-3");
    await vi.waitFor(() => expect(getRefreshToken()).toBe("refresh-3"));
    expect(getAccessToken()).toBe("access-of-refresh-3");
  });

  it("onglet resté en arrière : le jeton refusé est récupéré auprès de la copie, sans déconnexion", async () => {
    const api = rotatingApi();
    const copy = fakeTab("refresh-1");
    // La copie a renouvelé deux fois sans que cet onglet reçoive les annonces (onglet suspendu).
    copy.port.rotate({ access: "stale", refresh: "refresh-8" }, ["refresh-1"]);
    copy.port.rotate({ access: "stale", refresh: "refresh-9" }, ["refresh-8"]);
    api.used.add("refresh-1");

    await expect(apiGet("/x/")).resolves.toEqual({ ok: true });

    expect(getRefreshToken()).not.toBe("refresh-1");
    expect(getRefreshToken()).not.toBeNull();
  });

  it("sans copie pour répondre, un jeton refusé ferme la session", async () => {
    const api = rotatingApi();
    api.used.add("refresh-1");

    await expect(apiGet("/x/")).rejects.toMatchObject({ status: 401 });

    expect(getRefreshToken()).toBeNull();
  });

  it("deux comptes ouverts dans deux onglets ne se mélangent jamais", async () => {
    const api = rotatingApi();
    const other = fakeTab("other-account-1");

    await apiGet("/x/");
    other.rotate("other-account-2");
    await settle();
    expect(getRefreshToken()).toBe("refresh-2");
    expect(other.state.refresh).toBe("other-account-2");

    // La déconnexion de l'autre compte ne ferme pas celui-ci.
    other.sync.announceEnd(["other-account-1", "other-account-2"]);
    await settle();
    expect(getRefreshToken()).toBe("refresh-2");

    // Même refusé, cet onglet ne reçoit rien de l'autre compte.
    setSessionTokens({ access: "expired", refresh: "refresh-1" });
    api.used.add("refresh-1");
    await expect(apiGet("/x/")).rejects.toMatchObject({ status: 401 });
    expect(getRefreshToken()).toBeNull();
    expect(other.state.refresh).toBe("other-account-2");
  });

  it("une nouvelle connexion dans cet onglet le détache de l'ancienne session", async () => {
    setSessionTokens({ access: "access-b", refresh: "second-account" });
    const original = fakeTab("refresh-1");

    original.rotate("refresh-2");
    original.sync.announceEnd(["refresh-1", "refresh-2"]);
    await settle();

    expect(getRefreshToken()).toBe("second-account");
  });

  it("aucun jeton ne circule en clair sur le canal", async () => {
    const spy = new BroadcastChannel("vesta:session-sync");
    const seen: { data: ArrayBuffer }[] = [];
    spy.onmessage = (event) => seen.push(event.data as { data: ArrayBuffer });
    fakeTab("refresh-secret-1").rotate("refresh-secret-2");

    await vi.waitFor(() => expect(seen.length).toBeGreaterThan(0));
    spy.close();

    expect(JSON.stringify(seen[0]) + new TextDecoder().decode(seen[0]!.data)).not.toContain("secret");
  });

  it("déconnexion volontaire avec jeton d'accès expiré : le jeton courant est révoqué et la copie fermée", async () => {
    const api = rotatingApi();
    const copy = fakeTab("refresh-1");
    const other = fakeTab("other-account-1");
    const { result } = renderHook(() => useAuth(), { wrapper });

    await act(() => result.current.logout());

    expect(api.loggedOut).toEqual(["refresh-2"]);
    expect(getRefreshToken()).toBeNull();
    await vi.waitFor(() => expect(copy.state.refresh).toBeNull());
    expect(other.state.refresh).toBe("other-account-1");
  });

  it("après un changement de mot de passe, la session de l'onglet est rouverte", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(json(200, { access: "new-access", refresh: "new-refresh", ...identity })),
    );
    const { result } = renderHook(() => useAuth(), { wrapper });

    await act(() => result.current.reopenSession("NouveauMotDePasse9"));

    expect(getRefreshToken()).toBe("new-refresh");
  });
});
