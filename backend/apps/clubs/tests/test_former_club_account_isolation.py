"""Étanchéité : un ancien club (adhésion « Parti ») n'agit pas sur le compte
d'un joueur désormais membre d'un autre club (CLAUDE.md règle n° 8)."""

from __future__ import annotations

import datetime

import pytest
from django.core.files.uploadedfile import SimpleUploadedFile
from django.urls import reverse
from rest_framework import status

from apps.audit.models import AuditLog
from apps.clubs import services as clubs_services
from apps.clubs.models import Membership
from apps.clubs.tests.factories import MembershipFactory
from apps.core.tests.clock import club_today
from apps.mercato import services as mercato_services
from apps.mercato.models import TransferOffer
from apps.mercato.tests.conftest import build_mercato_club_context, client_for

pytestmark = pytest.mark.django_db


@pytest.fixture
def scene():
    home, former, buyer = (build_mercato_club_context() for _ in range(3))
    player = home.player
    gone = MembershipFactory(club=former.club, user=player.user, status=Membership.Status.DEPARTED)
    mercato_services.set_market_availability(membership=player, actor=player.user, is_on_market=True)
    offer = mercato_services.create_transfer_offer(
        initiated_by=buyer.president.user, target_club=buyer.club, target_membership=player, message="Bonjour"
    )
    return home, former, gone, offer


def _young(club):
    return club_today(club) - datetime.timedelta(days=16 * 365)


def _import(ctx, email, birth_date):
    content = f"email,prenom,nom,telephone,date_naissance,numero\n{email},A,B,+243000,{birth_date.isoformat()},77\n"
    return clubs_services.import_players_from_csv(
        club=ctx.club, imported_by=ctx.president.user, csv_file=SimpleUploadedFile("j.csv", content.encode())
    )


def _assert_untouched(home, former, gone, offer, before):
    player = home.player
    player.user.refresh_from_db()
    assert (player.user.birth_date, player.user.phone) == before
    assert TransferOffer.objects.get(pk=offer.pk).status == TransferOffer.Status.SENT
    assert Membership.all_objects.get(pk=player.pk).is_on_transfer_market is True
    assert Membership.all_objects.get(pk=gone.pk).jersey_number != 77
    assert not AuditLog.objects.filter(actor=former.president.user, action_type__startswith="mercato.").exists()
    assert not AuditLog.objects.filter(actor=former.president.user, action_type__startswith="accounts.").exists()
    assert not AuditLog.objects.filter(club=home.club, actor=former.president.user).exists()


@pytest.mark.parametrize("current", [Membership.Status.ACTIVE, Membership.Status.PENDING])
def test_former_club_cannot_rewrite_the_account_by_import(scene, current):
    home, former, gone, offer = scene
    Membership.all_objects.filter(pk=home.player.pk).update(status=current)
    before = (home.player.user.birth_date, home.player.user.phone)

    summary = _import(former, home.player.user.email, _young(former.club))

    assert [row.outcome for row in summary.rows] == ["failed"]
    assert "ne peut pas être ajouté" in summary.rows[0].message
    _assert_untouched(home, former, gone, offer, before)


def test_former_club_cannot_rewrite_the_account_by_manual_add(scene):
    home, former, gone, offer = scene
    before = (home.player.user.birth_date, home.player.user.phone)

    response = client_for(former.president.user).post(
        reverse("clubs:players-add"),
        {
            "email": home.player.user.email,
            "first_name": "A",
            "last_name": "B",
            "phone": "+243000",
            "position": "forward",
            "jersey_number": 77,
            "birth_date": _young(former.club).isoformat(),
            "sponsor_membership_id": former.player.pk,
        },
        format="json",
    )

    assert response.status_code == status.HTTP_400_BAD_REQUEST, response.data
    assert "ne peut pas être ajouté" in response.data["detail"]
    _assert_untouched(home, former, gone, offer, before)


def test_player_gone_from_every_club_is_still_taken_back(scene):
    home, former, gone, offer = scene
    Membership.all_objects.filter(pk=home.player.pk).update(status=Membership.Status.DEPARTED)

    summary = _import(former, home.player.user.email, datetime.date(1988, 3, 2))

    assert [row.outcome for row in summary.rows] == ["updated"], summary.rows
    home.player.user.refresh_from_db()
    assert home.player.user.birth_date == datetime.date(1988, 3, 2)
