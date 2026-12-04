import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { clearSessionTokens } from "../auth/session";
import { signInForTest } from "../test/session";
import { summarizeOfflineQueues } from "./offlineQueueSummary";
import { useOfflineActionQueue } from "./useOfflineActionQueue";

const KEY = "vesta.offline.session-attendance.7";

function setOnline(value: boolean): void {
  Object.defineProperty(window.navigator, "onLine", { value, configurable: true });
}

function stored(): Array<{ owner?: unknown; payload: { id: number } }> {
  return JSON.parse(window.localStorage.getItem(KEY) ?? "[]");
}

function mount(processItem: (payload: { id: number }) => Promise<void>, onRejected = vi.fn()) {
  return renderHook(() => useOfflineActionQueue<{ id: number }>({ storageKey: KEY, processItem, onRejected }));
}

describe("file hors connexion rattachée à son auteur (CDC 6.6)", () => {
  beforeEach(() => {
    window.localStorage.clear();
    window.sessionStorage.clear();
    setOnline(true);
  });

  it("n'enregistre que les identifiants de l'utilisateur et du club", () => {
    signInForTest(3, 9);
    setOnline(false);
    const { result } = mount(vi.fn());
    act(() => void result.current.enqueue({ id: 1 }));

    expect(stored()[0]?.owner).toEqual({ userId: 3, clubId: 9 });
    expect(window.localStorage.getItem(KEY)).not.toMatch(/access-test|refresh-test|@/);
  });

  it("conserve l'action sur session expirée puis la rejoue après reconnexion du même utilisateur", async () => {
    signInForTest(3, 9);
    const onRejected = vi.fn();
    const expired = vi.fn().mockImplementation(async () => {
      clearSessionTokens();
      throw { status: 401, detail: "Votre session a expiré. Reconnectez-vous." };
    });
    const first = mount(expired, onRejected);
    act(() => void first.result.current.enqueue({ id: 1 }));
    await waitFor(() => expect(first.result.current.isSyncing).toBe(false));
    expect(stored()).toHaveLength(1);
    expect(onRejected).not.toHaveBeenCalled();
    first.unmount();

    signInForTest(3, 9);
    expect(summarizeOfflineQueues().own).toMatchObject([{ href: "/seances/7", count: 1 }]);
    const processItem = vi.fn().mockResolvedValue(undefined);
    mount(processItem);
    await waitFor(() => expect(stored()).toHaveLength(0));
    expect(processItem).toHaveBeenCalledWith({ id: 1 });
  });

  it.each([
    ["un autre utilisateur", 4, 9],
    ["le même utilisateur dans un autre club", 3, 10],
  ])("ne montre ni ne rejoue l'action sous %s", async (_label, userId, clubId) => {
    signInForTest(3, 9);
    setOnline(false);
    const first = mount(vi.fn());
    act(() => void first.result.current.enqueue({ id: 1 }));
    first.unmount();

    signInForTest(userId, clubId);
    setOnline(true);
    const processItem = vi.fn().mockResolvedValue(undefined);
    const { result } = mount(processItem);
    expect(result.current.pendingCount).toBe(0);
    act(() => void result.current.enqueue({ id: 2 }));
    await waitFor(() => expect(processItem).toHaveBeenCalledWith({ id: 2 }));
    await waitFor(() => expect(result.current.pendingCount).toBe(0));

    expect(processItem).toHaveBeenCalledTimes(1);
    expect(stored().map((item) => item.payload.id)).toEqual([1]);
    expect(summarizeOfflineQueues()).toEqual({ own: [], unknownCount: 0 });
  });

  it("garde sans jamais l'envoyer une action antérieure sans auteur", async () => {
    window.localStorage.setItem(KEY, JSON.stringify([{ id: "a", createdAt: "2026-12-01T08:00:00Z", payload: { id: 1 } }]));
    signInForTest(3, 9);
    const processItem = vi.fn().mockResolvedValue(undefined);
    const { result } = mount(processItem);
    act(() => result.current.retryNow());
    await waitFor(() => expect(result.current.isSyncing).toBe(false));

    expect(processItem).not.toHaveBeenCalled();
    expect(result.current.pendingCount).toBe(0);
    expect(stored()).toHaveLength(1);
    expect(summarizeOfflineQueues()).toEqual({ own: [], unknownCount: 1 });
  });

  it("n'envoie rien sans session ouverte", async () => {
    signInForTest(3, 9);
    setOnline(false);
    const processItem = vi.fn().mockResolvedValue(undefined);
    const { result } = mount(processItem);
    act(() => void result.current.enqueue({ id: 1 }));
    act(() => clearSessionTokens());
    setOnline(true);
    act(() => result.current.retryNow());
    await waitFor(() => expect(result.current.isSyncing).toBe(false));

    expect(processItem).not.toHaveBeenCalled();
    expect(stored()).toHaveLength(1);
  });
});
