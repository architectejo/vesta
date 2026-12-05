import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SessionDetail } from "../../../api/sport";
import { AuthProvider } from "../../../auth/AuthContext";
import { ProtectedRoute } from "../../../auth/ProtectedRoute";
import { setActiveSupportSession } from "../../../auth/supportSession";
import { ToastProvider } from "../../../design-system";
import { signInForTest } from "../../../test/session";
import { SupportSeancePage } from "./SupportEventPages";

vi.mock("../../../api/sport", async () => {
  const actual = await vi.importActual<typeof import("../../../api/sport")>("../../../api/sport");
  return { ...actual, getSession: vi.fn(), unlockEvent: vi.fn(), relockEvent: vi.fn() };
});
vi.mock("../../../api/clubs", async () => {
  const actual = await vi.importActual<typeof import("../../../api/clubs")>("../../../api/clubs");
  return { ...actual, getMyProfile: vi.fn() };
});
import { getMyProfile } from "../../../api/clubs";
import { getSession, unlockEvent } from "../../../api/sport";

function detail(overrides: Partial<SessionDetail> = {}): SessionDetail {
  return {
    id: 7,
    kind: "session",
    event_date: "2026-11-29",
    season_id: 1,
    is_locked: true,
    unlocked_by: null,
    unlocked_at: null,
    unlock_reason: "",
    unlock_expires_at: null,
    can_relock: false,
    can_unlock: true,
    club_timezone: "Africa/Kinshasa",
    gathering_time: "07:30:00",
    late_arrival_cutoff: "08:00:00",
    location: "",
    team_a_color: "#000000",
    team_b_color: "#ffffff",
    team_a_formation: "",
    team_b_formation: "",
    instructions: "",
    late_arrival_counts_absent: true,
    counts: { present: 0, late: 0, excused: 0, not_marked: 0 },
    attendances: [],
    team_a: [],
    team_b: [],
    unassigned: { to_place_manually: [], cannot_play: [] },
    ...overrides,
  };
}

function startSupport(expiresInMs = 3_600_000): void {
  setActiveSupportSession({
    id: "5",
    clubId: 1,
    clubName: "Club Test",
    reason: "Demande",
    expiresAt: new Date(Date.now() + expiresInMs).toISOString(),
  });
}

function view() {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ToastProvider>
        <AuthProvider>
          <MemoryRouter initialEntries={["/seances/7"]}>
            <Routes>
              <Route
                path="/seances/:id"
                element={
                  <ProtectedRoute supportView={<SupportSeancePage />}>
                    <p>Page du club</p>
                  </ProtectedRoute>
                }
              />
              <Route path="/admin" element={<p>Administration</p>} />
            </Routes>
          </MemoryRouter>
        </AuthProvider>
      </ToastProvider>
    </QueryClientProvider>,
  );
}

describe("Pages de séance en session de support", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.sessionStorage.clear();
    signInForTest(1, null, true);
    vi.mocked(getSession).mockResolvedValue(detail());
  });

  it("renvoie le Superuser vers /admin sans session de support", () => {
    view();
    expect(screen.getByText("Administration")).toBeInTheDocument();
    expect(getSession).not.toHaveBeenCalled();
  });

  it("renvoie vers /admin quand la session est expirée", () => {
    startSupport(-1000);
    view();
    expect(screen.getByText("Administration")).toBeInTheDocument();
  });

  it("retire la page à l'heure d'expiration, sans action de l'utilisateur", async () => {
    startSupport(300);
    view();
    expect(screen.queryByText("Administration")).not.toBeInTheDocument();
    expect(await screen.findByText("Administration", {}, { timeout: 3000 })).toBeInTheDocument();
    expect(window.sessionStorage.getItem("vesta:support-session")).toBeNull();
  });

  it("propose le seul déverrouillage, avec motif obligatoire, sans lire de profil de club", async () => {
    startSupport();
    vi.mocked(unlockEvent).mockResolvedValue(detail());
    view();
    expect(await screen.findByText(/Consultation de support, en lecture seule/)).toBeInTheDocument();
    await userEvent.click(await screen.findByRole("button", { name: "Déverrouiller" }));
    const dialog = screen.getByRole("dialog");
    await userEvent.click(within(dialog).getByRole("button", { name: "Déverrouiller" }));
    expect(within(dialog).getByText("Indiquez le motif du déverrouillage.")).toBeInTheDocument();
    expect(unlockEvent).not.toHaveBeenCalled();

    await userEvent.type(within(dialog).getByRole("textbox"), "Demande du Président");
    await userEvent.click(within(dialog).getByRole("button", { name: "Déverrouiller" }));
    await waitFor(() => expect(unlockEvent).toHaveBeenCalledWith(7, "Demande du Président"));

    expect(screen.queryByRole("button", { name: /Arrivé|Sélectionner|Re-verrouiller|blessure/i })).not.toBeInTheDocument();
    expect(getMyProfile).not.toHaveBeenCalled();
  });

  it("propose le re-verrouillage sur un événement déverrouillé, puis ferme la page avec la session", async () => {
    startSupport();
    vi.mocked(getSession).mockResolvedValue(detail({ is_locked: false, can_unlock: false, can_relock: true }));
    view();
    expect(await screen.findByRole("button", { name: "Re-verrouiller" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Déverrouiller" })).not.toBeInTheDocument();

    act(() => setActiveSupportSession(null));
    expect(screen.getByText("Administration")).toBeInTheDocument();
  });
});
