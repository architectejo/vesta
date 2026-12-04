"""Vue « Mon solde » : simple sérialisation du service (CLAUDE.md §5, règle n° 2).

La vue ne recalcule jamais le solde : elle renvoie exactement ce que
``services.get_balance_summary`` / ``services.is_in_good_standing``
calculent (CDC 4.4.2).
"""

from __future__ import annotations

import datetime
from decimal import Decimal

import pytest
from django.urls import reverse
from rest_framework import status

from apps.treasury import services
from apps.treasury.models import ContributionType
from apps.treasury.tests.conftest import ClubContext
from apps.treasury.tests.test_views_contribution_types import client_for

pytestmark = pytest.mark.django_db


def put_player_in_debt(ctx: ClubContext) -> None:
    """Un montant dû de 10 $ pour mars 2026, échu depuis longtemps."""

    ctx.player.joined_on = datetime.date(2025, 12, 1)
    ctx.player.save(update_fields=["joined_on"])
    services.create_contribution_type(
        club=ctx.club,
        created_by=ctx.president.user,
        name="Mensuelle",
        nature=ContributionType.Nature.MANDATORY,
        periodicity=ContributionType.Periodicity.MONTHLY,
        amount="10",
        now=datetime.datetime(2026, 1, 5, tzinfo=datetime.timezone.utc),
    )
    services.generate_dues_for_period(club=ctx.club, period=datetime.date(2026, 3, 1), actor=ctx.treasurer.user)


def test_player_in_debt_sees_the_service_summary(ctx: ClubContext):
    put_player_in_debt(ctx)

    response = client_for(ctx.player.user).get(reverse("treasury:my-balance"))

    assert response.status_code == status.HTTP_200_OK, response.data
    assert response.data == {
        "membership_id": ctx.player.pk,
        "club_id": ctx.club.pk,
        "currency": "USD",
        "balance": "-10.00",
        "amount_due": "10.00",
        "is_in_good_standing": False,
        # Décision du client du 04/12/2026 : le joueur lit SA situation à la
        # 2e personne, montant au format « 10 USD » (pas « 10.00 USD »).
        "reason": "Vous êtes en dette : 10 USD à régulariser.",
    }
    good, amount_due, reason = services.is_in_good_standing(ctx.player)
    # Le service exposé aux autres modules garde la 3e personne.
    assert (good, amount_due, reason) == (False, Decimal("10.00"), "Le joueur est en dette : 10 USD à régulariser.")


def test_player_in_good_standing_reads_second_person(ctx: ClubContext):
    response = client_for(ctx.player.user).get(reverse("treasury:my-balance"))

    assert response.status_code == status.HTTP_200_OK, response.data
    assert response.data["reason"] == "Vous êtes en ordre."
    assert response.data["is_in_good_standing"] is True


def test_board_reads_the_same_player_in_third_person(ctx: ClubContext):
    """Le Trésorier qui consulte la situation du joueur (onglet « Grille »
    de la fiche membre) garde la 3e personne, même format de montant ; le
    joueur, sur « Mes cotisations », lit la 2e personne."""

    put_player_in_debt(ctx)
    year = services.get_club_today(ctx.club).year
    board = client_for(ctx.treasurer.user).get(reverse("treasury:member-grid", args=[ctx.player.pk, year]))
    assert board.status_code == status.HTTP_200_OK, board.data
    assert board.data["player_status"]["reason"] == "Le joueur est en dette : 10 USD à régulariser."

    own = client_for(ctx.player.user).get(reverse("treasury:my-grid", args=[year]))
    assert own.status_code == status.HTTP_200_OK, own.data
    assert own.data["player_status"]["reason"] == "Vous êtes en dette : 10 USD à régulariser."


@pytest.mark.parametrize(
    "amount, currency, expected",
    [
        ("30", "USD", "30 USD"),
        ("30.00", "USD", "30 USD"),
        ("12.5", "USD", "12,50 USD"),
        ("1250", "USD", "1 250 USD"),
        ("25000", "CDF", "25 000 CDF"),
        ("-10", "USD", "-10 USD"),
        ("0.005", "USD", "0,01 USD"),
    ],
)
def test_format_amount(amount, currency, expected):
    assert services.format_amount(Decimal(amount), currency) == expected


def test_pending_membership_reason_uses_the_same_amount_format(ctx: ClubContext):
    ctx.player.status = ctx.player.Status.PENDING
    summary = services._membership_summary(ctx.player, Decimal("-30.00"), "USD")
    assert summary.reason == "Adhésion en attente : 30 USD à régler."
    assert summary.reason_for(is_self=True) == summary.reason


def test_summary_service_is_consistent_with_is_in_good_standing(ctx: ClubContext):
    put_player_in_debt(ctx)

    summary = services.get_balance_summary(ctx.player)

    assert summary.balance == services.get_balance(ctx.player) == Decimal("-10.00")
    assert services.is_in_good_standing(ctx.player) == (
        summary.is_in_good_standing,
        summary.amount_due,
        summary.reason,
    )


def test_player_in_good_standing_gets_zero_amount_due(ctx: ClubContext):
    summary = services.get_balance_summary(ctx.player)

    assert summary.is_in_good_standing is True
    assert str(summary.amount_due) == "0.00"
    assert str(summary.balance) == "0.00"
    assert summary.reason == "Le joueur est en ordre."
