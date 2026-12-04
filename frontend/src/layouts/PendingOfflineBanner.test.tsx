import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it } from "vitest";
import { signInForTest } from "../test/session";
import { PendingOfflineBanner } from "./PendingOfflineBanner";

function seed(key: string, owner: { userId: number; clubId: number } | undefined): void {
  window.localStorage.setItem(key, JSON.stringify([{ id: "a", createdAt: "2026-12-01T08:00:00Z", payload: {}, owner }]));
}

function view(path = "/") {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <PendingOfflineBanner />
    </MemoryRouter>,
  );
}

describe("PendingOfflineBanner", () => {
  beforeEach(() => {
    window.localStorage.clear();
    window.sessionStorage.clear();
    signInForTest(3, 9);
  });

  it("signale les saisies de l'utilisateur avec un lien vers la page concernée", () => {
    seed("vesta.offline.match-attendance.12", { userId: 3, clubId: 9 });
    view();
    expect(screen.getByText(/Saisies en attente d'envoi : 1/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Pointages d'un match \(1\)/ })).toHaveAttribute("href", "/matchs/12");
  });

  it("ne dit rien des saisies d'un autre compte", () => {
    seed("vesta.offline.injury-report.session.4", { userId: 8, clubId: 9 });
    const { container } = view();
    expect(container).toBeEmptyDOMElement();
  });

  it("annonce les saisies sans auteur comme non envoyées, et se masque sur « Compris »", async () => {
    seed("vesta.offline.session-attendance.4", undefined);
    view();
    expect(screen.getByText(/Elles ne seront pas envoyées/)).toBeInTheDocument();
    // On ignore à qui elles sont : ni lien, ni événement.
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
    expect(screen.queryByText(/séance|match/i)).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Compris" }));
    expect(screen.queryByText(/Elles ne seront pas envoyées/)).not.toBeInTheDocument();
    expect(window.localStorage.getItem("vesta.offline.session-attendance.4")).not.toBeNull();
  });
});
