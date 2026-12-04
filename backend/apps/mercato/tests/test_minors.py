"""Mineurs et joueurs sans date de naissance exclus du marché (décision du
client du 04/12/2026 ; CDC 4.14, 7.5, 10.3 n° 65)."""

from __future__ import annotations

import datetime

import pytest
from django.urls import reverse
from rest_framework import status

from apps.audit.models import AuditLog
from apps.clubs.models import Membership
from apps.core.tests.clock import club_today, freeze_at_2330_utc
from apps.mercato import services
from apps.mercato.tests.conftest import MercatoClubContext, build_mercato_club_context, client_for

pytestmark = pytest.mark.django_db


def _years_before(day: datetime.date, years: int) -> datetime.date:
    try:
        return day.replace(year=day.year - years)
    except ValueError:  # 29 février
        return day.replace(year=day.year - years, day=28)


def _set_birth_date(membership, birth_date) -> None:
    membership.user.birth_date = birth_date
    membership.user.save()


def _force_on_market(membership) -> None:
    """Indicateur resté coché (activé avant la décision)."""

    Membership.all_objects.filter(pk=membership.pk).update(is_on_transfer_market=True)
    membership.refresh_from_db()


def _minor_birth_date(club) -> datetime.date:
    # Aura 18 ans demain.
    return _years_before(club_today(club) + datetime.timedelta(days=1), 18)


def _market_ids(viewer) -> list[int]:
    data = client_for(viewer.user).get(reverse("mercato:market-list")).data
    assert data["count"] == len(data["results"])
    return [row["membership_id"] for row in data["results"]]


@pytest.mark.parametrize("case", ["minor", "no_birth_date"])
def test_activation_is_refused_with_french_message(ctx: MercatoClubContext, case):
    _set_birth_date(ctx.player, _minor_birth_date(ctx.club) if case == "minor" else None)
    client = client_for(ctx.player.user)
    url = reverse("mercato:availability")

    initial = client.get(url).data
    assert initial["can_join_market"] is False
    assert "majeurs" in initial["unavailable_reason"]

    response = client.patch(url, {"is_on_transfer_market": True}, format="json")

    assert response.status_code == status.HTTP_400_BAD_REQUEST
    assert response.data["detail"] == initial["unavailable_reason"]
    assert ("date de naissance" in response.data["detail"]) is (case == "no_birth_date")
    ctx.player.refresh_from_db()
    assert ctx.player.is_on_transfer_market is False
    assert not AuditLog.objects.filter(action_type="mercato.availability.changed").exists()


def test_ineligible_player_can_still_withdraw(ctx: MercatoClubContext):
    _set_birth_date(ctx.player, None)
    _force_on_market(ctx.player)

    response = client_for(ctx.player.user).patch(
        reverse("mercato:availability"), {"is_on_transfer_market": False}, format="json"
    )

    assert response.status_code == status.HTTP_200_OK
    ctx.player.refresh_from_db()
    assert ctx.player.is_on_transfer_market is False


def test_exactly_eighteen_today_is_eligible(ctx: MercatoClubContext, other_ctx: MercatoClubContext):
    _set_birth_date(other_ctx.player, _years_before(club_today(other_ctx.club), 18))
    services.set_market_availability(membership=other_ctx.player, actor=other_ctx.player.user, is_on_market=True)

    assert _market_ids(ctx.president) == [other_ctx.player.pk]


@pytest.mark.parametrize("case", ["minor", "no_birth_date"])
def test_ineligible_player_is_hidden_even_if_flag_is_set(
    ctx: MercatoClubContext, other_ctx: MercatoClubContext, case
):
    _set_birth_date(other_ctx.player, _minor_birth_date(other_ctx.club) if case == "minor" else None)
    _force_on_market(other_ctx.player)
    url = reverse("mercato:player-public-detail", args=[other_ctx.player.pk])

    assert _market_ids(ctx.president) == []
    assert _market_ids(other_ctx.president) == []
    assert client_for(ctx.president.user).get(url).status_code == status.HTTP_404_NOT_FOUND
    assert client_for(other_ctx.president.user).get(url).status_code == status.HTTP_404_NOT_FOUND

    availability = client_for(other_ctx.player.user).get(reverse("mercato:availability")).data
    assert availability["is_on_transfer_market"] is False

    response = client_for(ctx.president.user).post(
        reverse("mercato:offer-create"),
        {"target_membership_id": other_ctx.player.pk, "message": "Bonjour"},
        format="json",
    )
    assert response.status_code == status.HTTP_400_BAD_REQUEST
    assert "majeur" not in response.data["detail"] and "naissance" not in response.data["detail"]


@pytest.mark.parametrize("state", [Membership.Status.DEPARTED, Membership.Status.PENDING])
def test_public_profile_refuses_inactive_membership(
    ctx: MercatoClubContext, other_ctx: MercatoClubContext, state
):
    _force_on_market(other_ctx.player)
    Membership.all_objects.filter(pk=other_ctx.player.pk).update(status=state)
    url = reverse("mercato:player-public-detail", args=[other_ctx.player.pk])

    assert client_for(ctx.president.user).get(url).status_code == status.HTTP_404_NOT_FOUND
    assert client_for(other_ctx.president.user).get(url).status_code == status.HTTP_404_NOT_FOUND


def test_majority_is_assessed_on_the_player_club_date(monkeypatch):
    """À 23:30 UTC, Kinshasa est au lendemain, pas Los Angeles : le même
    anniversaire rend majeur dans l'un et pas encore dans l'autre."""

    today = freeze_at_2330_utc(monkeypatch, datetime.date(2026, 3, 10))
    viewer = build_mercato_club_context()
    kinshasa = build_mercato_club_context()
    western = build_mercato_club_context(timezone_name="America/Los_Angeles")
    for context in (kinshasa, western):
        _set_birth_date(context.player, _years_before(today, 18))
        _force_on_market(context.player)

    assert _market_ids(viewer.president) == [kinshasa.player.pk]
