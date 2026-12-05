import { act, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ToastProvider } from "../design-system";
import { SCRUBBED_REFUSAL_MESSAGE } from "../hooks/offlineQueueLogout";
import { useOfflineActionQueue } from "../hooks/useOfflineActionQueue";
import { ForcedPasswordChangeModal } from "../routes/onboarding/ForcedPasswordChangeModal";
import { REFUSED_MEASURES_KEY } from "../routes/sport/performance/useMeasureOutbox";
import { signInForTest } from "../test/session";
import { AuthProvider, useAuth } from "./AuthContext";
import { clearSessionTokens, getAccessToken } from "./session";

vi.mock("../api/auth", async () => {
  const actual = await vi.importActual<typeof import("../api/auth")>("../api/auth");
  return { ...actual, logout: vi.fn() };
});
import { logout as apiLogout } from "../api/auth";

const INJURY = "vesta.offline.injury-report.session.4";
const MATCH_INJURY = "vesta.offline.injury-report.match.5";
const ATTENDANCE = "vesta.offline.session-attendance.4";
const MEASURES = "vesta.offline.performance-measures";

const ME = { userId: 3, clubId: 9 };
const OTHER = { userId: 8, clubId: 9 };

function entry(id: string, owner: { userId: number; clubId: number } | undefined, payload: object = {}) {
  return { id, createdAt: "2026-12-04T08:00:00Z", payload, owner };
}

function seed(key: string, value: unknown[]): void {
  window.localStorage.setItem(key, JSON.stringify(value));
}

const read = (key: string) => window.localStorage.getItem(key);

function seedAll(): void {
  seed(INJURY, [entry("mine", ME, { circumstances: "cheville" }), entry("other", OTHER), entry("unknown", undefined)]);
  // Même compte, autre club : ses blessures sont aussi les siennes.
  seed(MATCH_INJURY, [entry("mine-2", { userId: 3, clubId: 2 })]);
  seed(ATTENDANCE, [entry("att", ME, { membershipId: 1, clientUuid: "u", clientRecordedAt: "2026-12-04T08:00:00Z" })]);
  seed(MEASURES, [entry("lot", ME, { eventId: 4, body: { items: [{ membership_id: 1 }, { membership_id: 2 }] } })]);
  seed(REFUSED_MEASURES_KEY, [
    { id: "r1", owner: ME, message: "Jean est inapte : il ne peut pas être mesuré." },
    { id: "r2", owner: OTHER, message: "Message d'un autre compte" },
  ]);
}

const snapshot = () => [INJURY, MATCH_INJURY, ATTENDANCE, MEASURES, REFUSED_MEASURES_KEY].map(read);

function wrapper({ children }: { children: ReactNode }) {
  return (
    <ToastProvider>
      <AuthProvider>{children}</AuthProvider>
    </ToastProvider>
  );
}

let outcome: boolean | undefined;

function LogoutButton({ before }: { before?: () => Promise<unknown> }) {
  const { logout } = useAuth();
  return (
    <button type="button" onClick={() => void logout(before).then((done) => (outcome = done))}>
      Quitter
    </button>
  );
}

const dialog = () => screen.findByRole("dialog", { name: "Se déconnecter ?" });

describe("Déconnexion volontaire avec des saisies non envoyées (10.3 n° 199)", () => {
  beforeEach(() => {
    window.localStorage.clear();
    window.sessionStorage.clear();
    vi.mocked(apiLogout).mockReset().mockResolvedValue(undefined);
    outcome = undefined;
    signInForTest(3, 9);
  });

  it("sans saisie en attente : déconnexion directe, sans modale", async () => {
    seed(INJURY, [entry("other", OTHER), entry("unknown", undefined)]);
    const before = read(INJURY);
    render(<LogoutButton />, { wrapper });
    await userEvent.click(screen.getByRole("button", { name: "Quitter" }));
    await waitFor(() => expect(outcome).toBe(true));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(getAccessToken()).toBeNull();
    expect(read(INJURY)).toBe(before);
  });

  it("dit ce qui sera effacé et ce qui restera ; « Annuler » ne change rien", async () => {
    seedAll();
    const stored = snapshot();
    const before = vi.fn().mockResolvedValue(undefined);
    render(<LogoutButton before={before} />, { wrapper });
    await userEvent.click(screen.getByRole("button", { name: "Quitter" }));

    const box = await dialog();
    expect(within(box).getByText("Sera effacé de cet appareil")).toBeInTheDocument();
    expect(box).toHaveTextContent("2 déclarations de blessure non envoyées. Le Médecin ne les recevra pas.");
    expect(within(box).getByText("Restera sur cet appareil, rattaché à votre compte")).toBeInTheDocument();
    expect(box).toHaveTextContent("1 pointage non envoyé");
    expect(box).toHaveTextContent("2 mesures de performance non envoyées");
    expect(box).toHaveTextContent("1 mesure refusée par le serveur");

    await userEvent.click(within(box).getByRole("button", { name: "Annuler" }));
    await waitFor(() => expect(outcome).toBe(false));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(getAccessToken()).not.toBeNull();
    expect(apiLogout).not.toHaveBeenCalled();
    expect(before).not.toHaveBeenCalled();
    expect(snapshot()).toEqual(stored);
  });

  it("confirmation : efface ses blessures, garde ses pointages et mesures, ne touche pas aux autres", async () => {
    seedAll();
    const attendance = read(ATTENDANCE);
    const measures = read(MEASURES);
    render(<LogoutButton />, { wrapper });
    await userEvent.click(screen.getByRole("button", { name: "Quitter" }));
    await userEvent.click(within(await dialog()).getByRole("button", { name: "Se déconnecter" }));

    await waitFor(() => expect(outcome).toBe(true));
    expect(getAccessToken()).toBeNull();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(JSON.parse(read(INJURY)!).map((item: { id: string }) => item.id)).toEqual(["other", "unknown"]);
    expect(read(MATCH_INJURY)).toBeNull();
    expect(read(ATTENDANCE)).toBe(attendance);
    expect(read(MEASURES)).toBe(measures);
    expect(JSON.parse(read(REFUSED_MEASURES_KEY)!).map((item: { message: string }) => item.message)).toEqual([
      SCRUBBED_REFUSAL_MESSAGE,
      "Message d'un autre compte",
    ]);
  });

  it("pointages seuls : la modale n'annonce aucun effacement", async () => {
    seed(ATTENDANCE, [entry("att", ME)]);
    render(<LogoutButton />, { wrapper });
    await userEvent.click(screen.getByRole("button", { name: "Quitter" }));
    const box = await dialog();
    expect(box).toHaveTextContent("1 pointage non envoyé");
    expect(within(box).queryByText("Sera effacé de cet appareil")).not.toBeInTheDocument();
  });

  it("session expirée pendant la question : la modale se ferme et tout est gardé", async () => {
    seedAll();
    const stored = snapshot();
    render(<LogoutButton />, { wrapper });
    await userEvent.click(screen.getByRole("button", { name: "Quitter" }));
    await dialog();
    act(() => clearSessionTokens());
    await waitFor(() => expect(outcome).toBe(false));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(snapshot()).toEqual(stored);
  });

  it("tous les appareils : les blessures sont effacées avant le premier appel réseau", async () => {
    seedAll();
    let duringCall: Array<string | null> = [];
    const before = vi.fn(async () => {
      duringCall = [read(MATCH_INJURY), read(INJURY)];
    });
    render(<LogoutButton before={before} />, { wrapper });
    await userEvent.click(screen.getByRole("button", { name: "Quitter" }));
    expect(before).not.toHaveBeenCalled();
    await userEvent.click(within(await dialog()).getByRole("button", { name: "Se déconnecter" }));
    await waitFor(() => expect(outcome).toBe(true));
    expect(duringCall[0]).toBeNull();
    expect(duringCall[1]).not.toContain("cheville");
    expect(apiLogout).toHaveBeenCalledTimes(1);
    expect(read(MATCH_INJURY)).toBeNull();
  });

  it("tous les appareils en échec : pas de déconnexion, tout est remis, y compris les saisies ajoutées entre-temps", async () => {
    seedAll();
    const stored = snapshot();
    const { result } = renderHook(() => useAuth(), { wrapper });
    let failure: Promise<unknown> | undefined;
    act(() => {
      failure = result.current
        .logout(async () => {
          seed(MATCH_INJURY, [entry("late", ME)]);
          throw new Error("hors ligne");
        })
        .catch((e: Error) => e.message);
    });
    await userEvent.click(within(await dialog()).getByRole("button", { name: "Se déconnecter" }));
    await expect(failure).resolves.toBe("hors ligne");
    expect(getAccessToken()).not.toBeNull();
    expect(apiLogout).not.toHaveBeenCalled();
    expect(JSON.parse(read(MATCH_INJURY)!).map((item: { id: string }) => item.id)).toEqual(["mine-2", "late"]);
    expect(snapshot().filter((_, i) => i !== 1)).toEqual(stored.filter((_, i) => i !== 1));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("échec : ce qu'un autre onglet a envoyé ou supprimé entre-temps ne réapparaît pas", async () => {
    seedAll();
    const { result } = renderHook(() => useAuth(), { wrapper });
    let failure: Promise<unknown> | undefined;
    act(() => {
      failure = result.current
        .logout(async () => {
          // Autre onglet : la blessure d'un autre compte part, sa mesure refusée est supprimée.
          seed(INJURY, [entry("unknown", undefined)]);
          seed(REFUSED_MEASURES_KEY, []);
          throw new Error("hors ligne");
        })
        .catch((e: Error) => e.message);
    });
    await userEvent.click(within(await dialog()).getByRole("button", { name: "Se déconnecter" }));
    await expect(failure).resolves.toBe("hors ligne");
    expect(JSON.parse(read(INJURY)!).map((item: { id: string }) => item.id)).toEqual(["mine", "unknown"]);
    expect(JSON.parse(read(REFUSED_MEASURES_KEY)!)).toEqual([]);
  });

  it("changement de mot de passe obligatoire : « Se déconnecter » avertit aussi", async () => {
    seed(INJURY, [entry("mine", ME)]);
    render(<ForcedPasswordChangeModal onSuccess={vi.fn()} />, { wrapper });
    await userEvent.click(screen.getByRole("button", { name: "Se déconnecter" }));
    const box = await dialog();
    expect(box).toHaveTextContent("1 déclaration de blessure non envoyée. Le Médecin ne la recevra pas.");
    await userEvent.click(within(box).getByRole("button", { name: "Annuler" }));
    expect(getAccessToken()).not.toBeNull();
    expect(read(INJURY)).not.toBeNull();
  });

  it("autre onglet : sa file suit l'effacement et ne réécrit pas la blessure", () => {
    vi.spyOn(window.navigator, "onLine", "get").mockReturnValue(false);
    seed(INJURY, [entry("mine", ME)]);
    const { result } = renderHook(() => useOfflineActionQueue({ storageKey: INJURY, processItem: vi.fn() }));
    expect(result.current.pendingCount).toBe(1);
    act(() => {
      window.localStorage.removeItem(INJURY);
      window.dispatchEvent(new StorageEvent("storage", { key: INJURY }));
    });
    expect(result.current.pendingCount).toBe(0);
    act(() => void result.current.enqueue({}));
    expect(JSON.parse(read(INJURY)!)).toHaveLength(1);
    vi.restoreAllMocks();
  });
});
