import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Attendance } from "../../api/sport";
import { AttendanceDetailModal } from "./AttendanceDetailModal";

vi.mock("../../api/sport", async () => {
  const actual = await vi.importActual<typeof import("../../api/sport")>("../../api/sport");
  return { ...actual, correctAttendanceTime: vi.fn(), excuseSessionAttendance: vi.fn() };
});
vi.mock("./sportTime", async () => {
  const actual = await vi.importActual<typeof import("./sportTime")>("./sportTime");
  return { ...actual, useClubTimeZone: () => "Africa/Kinshasa" };
});
import { correctAttendanceTime, excuseSessionAttendance } from "../../api/sport";

// Pointage tel que servi à un Coach : le motif est masqué (10.3 n° 200).
const excused: Attendance = {
  id: 5,
  membership_id: 12,
  player: { membership_id: 12, name: "Jean Kabila" } as Attendance["player"],
  status: "excused_absent",
  status_label: "Absence excusée",
  arrived_at: null,
  excused_reason: "",
  marked_by: null,
  client_uuid: null,
};

function view() {
  render(
    <AttendanceDetailModal
      open
      sessionId={4}
      attendance={excused}
      eventDate="2026-12-04"
      arrivalRank={null}
      canCorrectTime
      isLocked={false}
      onClose={vi.fn()}
      onUpdated={vi.fn()}
    />,
  );
}

describe("Pointage d'un joueur absent excusé, motif masqué", () => {
  beforeEach(() => vi.clearAllMocks());

  it("affiche « Absent excusé » sans ligne de motif, et « Enregistrer » sans saisie n'écrit rien", async () => {
    view();
    expect(screen.getByText("Absent excusé")).toBeInTheDocument();
    expect(screen.queryByText(/Motif :/)).not.toBeInTheDocument();
    expect(screen.getByLabelText("Heure d'arrivée")).toHaveValue("");
    await userEvent.click(screen.getByRole("button", { name: "Enregistrer" }));
    expect(screen.getByText("Saisissez l'heure d'arrivée.")).toBeInTheDocument();
    expect(correctAttendanceTime).not.toHaveBeenCalled();
    expect(excuseSessionAttendance).not.toHaveBeenCalled();
  });

  it("ne remplace le motif que sur un choix explicite, jamais par un motif vide", async () => {
    vi.mocked(excuseSessionAttendance).mockResolvedValue(excused);
    view();
    await userEvent.click(screen.getByRole("button", { name: "Remplacer le motif" }));
    expect(screen.getByText(/vous remplacez le motif déjà saisi/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Enregistrer" }));
    expect(screen.getByText("Choisissez un motif.")).toBeInTheDocument();
    expect(excuseSessionAttendance).not.toHaveBeenCalled();

    await userEvent.click(screen.getByRole("button", { name: "Voyage" }));
    await userEvent.click(screen.getByRole("button", { name: "Enregistrer" }));
    await waitFor(() => expect(excuseSessionAttendance).toHaveBeenCalledWith(4, { membership_id: 12, reason: "Voyage" }));
  });
});
