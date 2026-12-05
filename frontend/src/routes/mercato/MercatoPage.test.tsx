import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../api/clubs", async () => {
  const actual = await vi.importActual<typeof import("../../api/clubs")>("../../api/clubs");
  return { ...actual, getMyProfile: vi.fn() };
});
vi.mock("../../api/mercato", async () => {
  const actual = await vi.importActual<typeof import("../../api/mercato")>("../../api/mercato");
  return { ...actual, getAvailability: vi.fn(), setAvailability: vi.fn(), listMyOffers: vi.fn() };
});

import { ApiError } from "../../api/client";
import { getMyProfile } from "../../api/clubs";
import { getAvailability, listMyOffers, setAvailability } from "../../api/mercato";
import { ToastProvider } from "../../design-system";
import { MercatoPage } from "./MercatoPage";

const REASON = "Le marché des transferts est réservé aux joueurs majeurs (18 ans ou plus).";

function renderPage() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <ToastProvider>
          <MercatoPage />
        </ToastProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("MercatoPage : « Ma disponibilité »", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(getMyProfile).mockResolvedValue({
      club: { id: 1, name: "Club de test" },
      roles: [],
    } as unknown as Awaited<ReturnType<typeof getMyProfile>>);
    vi.mocked(listMyOffers).mockResolvedValue({ count: 0, results: [] });
  });

  it("désactive l'interrupteur et affiche le motif renvoyé par l'API", async () => {
    vi.mocked(getAvailability).mockResolvedValue({
      is_on_transfer_market: false,
      can_join_market: false,
      unavailable_reason: REASON,
    });
    renderPage();

    expect(await screen.findByText(REASON)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Sur le marché" })).toBeDisabled();
    expect(screen.queryByText(/Passez « Sur le marché »/)).not.toBeInTheDocument();
  });

  it("liste une offre annulée avec le badge « Annulée »", async () => {
    vi.mocked(getAvailability).mockResolvedValue({
      is_on_transfer_market: false,
      can_join_market: false,
      unavailable_reason: REASON,
    });
    vi.mocked(listMyOffers).mockResolvedValue({
      count: 1,
      results: [
        { id: 9, status: "cancelled", target_club: { id: 2, name: "Club B", logo: null }, created_at: "2026-12-01T10:00:00Z", debt_amount: null },
      ] as unknown as Awaited<ReturnType<typeof listMyOffers>>["results"],
    });
    renderPage();

    expect(await screen.findByText("Annulée")).toBeInTheDocument();
    expect(screen.queryByText(/À régulariser/)).not.toBeInTheDocument();
  });

  it("affiche le refus de l'API à l'activation", async () => {
    vi.mocked(getAvailability).mockResolvedValue({
      is_on_transfer_market: false,
      can_join_market: true,
      unavailable_reason: null,
    });
    vi.mocked(setAvailability).mockRejectedValue(new ApiError(400, { detail: REASON }));
    renderPage();

    const button = await screen.findByRole("button", { name: "Sur le marché" });
    expect(button).toBeEnabled();
    fireEvent.click(button);

    expect(await screen.findByText(REASON)).toBeInTheDocument();
  });
});
