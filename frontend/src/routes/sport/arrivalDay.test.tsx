import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../../api/client";
import { ToastProvider } from "../../design-system";
import { arrivalMode } from "./arrivalDay";
import { ArrivalTimeModal } from "./ArrivalTimeModal";
import { BulkConfirmModal } from "./BulkAttendance";
import { RelockBanner } from "./RelockBanner";

vi.mock("../../api/clubs", async () => {
  const actual = await vi.importActual<typeof import("../../api/clubs")>("../../api/clubs");
  return { ...actual, getMyProfile: vi.fn().mockResolvedValue({ club: { timezone: "Africa/Kinshasa" }, roles: [] }) };
});

vi.mock("../../api/sport", async () => {
  const actual = await vi.importActual<typeof import("../../api/sport")>("../../api/sport");
  return { ...actual, relockEvent: vi.fn() };
});

import { relockEvent } from "../../api/sport";

function renderWithProviders(ui: React.ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <ToastProvider>{ui}</ToastProvider>
    </QueryClientProvider>,
  );
}

afterEach(() => vi.clearAllMocks());

describe("arrivalMode", () => {
  // 23:30 UTC le 03/12 = 00:30 le 04/12 à Kinshasa.
  const now = new Date("2026-12-03T23:30:00Z");

  it("juge le jour dans le fuseau du club", () => {
    expect(arrivalMode("2026-12-04", "Africa/Kinshasa", false, now)).toBe("now");
  });

  it("jour passé : heure à saisir avec le droit, rien sans", () => {
    expect(arrivalMode("2026-12-03", "Africa/Kinshasa", true, now)).toBe("enter_time");
    expect(arrivalMode("2026-12-03", "Africa/Kinshasa", false, now)).toBe("unavailable");
  });

  it("événement à venir : aucun pointage d'arrivée", () => {
    expect(arrivalMode("2026-12-05", "Africa/Kinshasa", true, now)).toBe("unavailable");
  });
});

describe("ArrivalTimeModal", () => {
  it("exige une heure, la rattache au jour de l'événement et affiche le refus de l'API", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn().mockResolvedValue("L'heure doit être comprise dans la journée de la séance.");
    const onClose = vi.fn();
    renderWithProviders(
      <ArrivalTimeModal
        playerName="Paul Ilunga"
        kind="session"
        eventDate="2026-11-29"
        timeZone="Africa/Kinshasa"
        onClose={onClose}
        onSubmit={onSubmit}
      />,
    );
    await user.click(screen.getByRole("button", { name: "Pointer" }));
    expect(screen.getByRole("alert")).toHaveTextContent("Saisissez l'heure d'arrivée.");
    expect(onSubmit).not.toHaveBeenCalled();

    await user.type(screen.getByLabelText("Heure d'arrivée"), "07:45");
    await user.click(screen.getByRole("button", { name: "Pointer" }));
    expect(onSubmit).toHaveBeenCalledWith("2026-11-29T06:45:00.000Z");
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("journée de la séance"));
    expect(onClose).not.toHaveBeenCalled();
  });
});

describe("BulkConfirmModal sur un jour passé", () => {
  it("bloque la confirmation tant que l'heure commune n'est pas saisie", async () => {
    const user = userEvent.setup();
    const onConfirm = vi.fn();
    renderWithProviders(
      <BulkConfirmModal
        open
        players={[{ id: 1, name: "Paul Ilunga" }]}
        canSetTime
        requireTime
        eventDate="2026-11-29"
        timeZone="Africa/Kinshasa"
        submitting={false}
        onCancel={() => {}}
        onConfirm={onConfirm}
      />,
    );
    expect(screen.getByRole("button", { name: "Pointer (1)" })).toBeDisabled();
    expect(screen.queryByRole("checkbox", { name: "Indiquer une autre heure d'arrivée" })).not.toBeInTheDocument();
    await user.type(screen.getByLabelText(/Heure d'arrivée commune/), "07:45");
    await user.click(screen.getByRole("button", { name: "Pointer (1)" }));
    expect(onConfirm).toHaveBeenCalledWith({ action: "arrive", arrivedAt: "2026-11-29T06:45:00.000Z" });
  });
});

describe("RelockBanner", () => {
  const event = { id: 7, can_relock: true, unlock_expires_at: "2026-12-04T23:00:00Z" };

  it("reste masqué sans can_relock", () => {
    renderWithProviders(<RelockBanner kind="session" event={{ ...event, can_relock: false }} onRelocked={() => {}} />);
    expect(screen.queryByRole("button", { name: "Re-verrouiller" })).not.toBeInTheDocument();
  });

  it("re-verrouille après confirmation puis recharge le détail", async () => {
    const user = userEvent.setup();
    const onRelocked = vi.fn();
    vi.mocked(relockEvent).mockResolvedValue({} as Awaited<ReturnType<typeof relockEvent>>);
    renderWithProviders(<RelockBanner kind="session" event={event} onRelocked={onRelocked} />);
    await user.click(screen.getByRole("button", { name: "Re-verrouiller" }));
    expect(screen.getByText("Re-verrouiller cette séance ?")).toBeInTheDocument();
    expect(relockEvent).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Confirmer le re-verrouillage" }));
    await waitFor(() => expect(onRelocked).toHaveBeenCalled());
    expect(relockEvent).toHaveBeenCalledWith(7);
  });

  it("affiche le refus de l'API dans la modale", async () => {
    const user = userEvent.setup();
    vi.mocked(relockEvent).mockRejectedValue(new ApiError(400, { detail: "Cet événement n'est pas déverrouillé." }));
    renderWithProviders(<RelockBanner kind="match" event={event} onRelocked={() => {}} />);
    await user.click(screen.getByRole("button", { name: "Re-verrouiller" }));
    await user.click(screen.getByRole("button", { name: "Confirmer le re-verrouillage" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Cet événement n'est pas déverrouillé.");
  });
});
