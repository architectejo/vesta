"""Joueurs devenus exclus du marché : offres ouvertes annulées, case « Sur le
marché » décochée (décision du client du 04/12/2026 ; CDC 4.14, 10.3 n° 65)."""

from __future__ import annotations

import datetime
import io

import pytest
from django.contrib.auth import get_user_model
from django.core.files.uploadedfile import SimpleUploadedFile
from django.core.management import call_command
from django.urls import reverse
from rest_framework import status

from apps.audit.models import AuditLog
from apps.clubs import services as clubs_services
from apps.clubs.models import Membership
from apps.core.reserved_accounts import SYSTEM_ACTOR_EMAIL
from apps.core.tests.clock import club_today
from apps.mercato import services
from apps.mercato.models import TransferOffer
from apps.mercato.tests.conftest import MercatoClubContext, client_for, make_debtor, make_member
from apps.notifications.models import Notification

pytestmark = pytest.mark.django_db

Status = TransferOffer.Status
CASES = ["minor", "no_birth_date"]


def _birth_date(club, case):
    if case == "no_birth_date":
        return None
    return club_today(club) - datetime.timedelta(days=16 * 365)


def _set_birth_date(membership, birth_date) -> None:
    """Écriture directe : simule une donnée antérieure à la règle."""

    membership.user.birth_date = birth_date
    membership.user.save()


def _put_on_market(membership) -> None:
    services.set_market_availability(membership=membership, actor=membership.user, is_on_market=True)


def _offer(buyer: MercatoClubContext, membership) -> TransferOffer:
    return services.create_transfer_offer(
        initiated_by=buyer.president.user, target_club=buyer.club, target_membership=membership, message="Bonjour"
    )


def _blocked_offer(seller, buyer, membership) -> TransferOffer:
    make_debtor(seller.club, membership)
    offer = services.respond_to_offer(offer=_offer(buyer, membership), actor=membership.user, accept=True)
    assert offer.status == Status.BLOCKED_DEBT
    return offer


def _status(offer) -> str:
    return TransferOffer.objects.get(pk=offer.pk).status


def _on_market(membership) -> bool:
    return Membership.all_objects.get(pk=membership.pk).is_on_transfer_market


def _update_profile(membership, **overrides):
    user = membership.user
    body = {"first_name": user.first_name, "last_name": user.last_name, **overrides}
    response = client_for(user).patch(reverse("accounts:profile-personal-info"), body, format="json")
    assert response.status_code == status.HTTP_200_OK, response.data
    return response


@pytest.mark.parametrize("case", CASES)
def test_profile_update_cancels_open_offers_and_unchecks_the_market(ctx, other_ctx, case):
    _put_on_market(ctx.player)
    sent = _offer(other_ctx, ctx.player)
    blocked = _blocked_offer(ctx, other_ctx, ctx.player)
    blocked_pk = blocked.pk
    accepted = _offer(other_ctx, ctx.player)
    TransferOffer.objects.filter(pk=accepted.pk).update(status=Status.ACCEPTED_BY_PLAYER)
    declined = services.respond_to_offer(offer=_offer(other_ctx, ctx.player), actor=ctx.player.user, accept=False)
    notifications = Notification.objects.count()
    birth_date = _birth_date(ctx.club, case)

    _update_profile(ctx.player, **({} if birth_date is None else {"birth_date": birth_date.isoformat()}))

    assert [_status(o) for o in (sent, blocked, accepted)] == [Status.CANCELLED] * 3
    assert _status(declined) == Status.DECLINED_BY_PLAYER
    assert _on_market(ctx.player) is False
    blocked.refresh_from_db()
    assert (blocked.debt_amount, blocked.debt_checked_at) == (None, None)
    # Aucune notification d'annulation n'est prévue au 4.14 / 4.17.
    assert Notification.objects.count() == notifications

    entries = AuditLog.objects.filter(action_type="mercato.transfer_offer.cancelled")
    assert entries.count() == 3
    for entry in entries:
        assert (entry.club_id, entry.actor_id) == (ctx.club.pk, ctx.player.user_id)
        assert entry.after == {"status": "cancelled", "debt_amount": None, "debt_checked_at": None}
    # L'effacement du contrôle de solde est tracé, dans le club du joueur seul.
    erased = entries.get(object_id=str(blocked_pk)).before
    assert erased["status"] == "blocked_debt" and erased["debt_amount"] and erased["debt_checked_at"]
    unchecked = AuditLog.objects.filter(action_type="mercato.availability.changed").order_by("-id").first()
    assert (unchecked.club_id, unchecked.after) == (ctx.club.pk, {"is_on_transfer_market": False})
    # Le journal rattaché au club offrant ne dit rien du retrait.
    assert not AuditLog.objects.filter(club=other_ctx.club, action_type__endswith="cancelled").exists()

    # Idempotent, et rien n'est recoché quand la date redevient celle d'un majeur.
    count = AuditLog.objects.filter(action_type__startswith="mercato.").count()
    assert not services.withdraw_ineligible_player(ctx.player.user, actor=ctx.player.user)
    _update_profile(ctx.player, birth_date="1990-01-15")
    assert AuditLog.objects.filter(action_type__startswith="mercato.").count() == count
    assert _on_market(ctx.player) is False and _status(sent) == Status.CANCELLED


def test_adult_profile_update_changes_nothing(ctx, other_ctx):
    _put_on_market(ctx.player)
    offer = _offer(other_ctx, ctx.player)

    _update_profile(ctx.player, birth_date="1985-06-01")

    assert _status(offer) == Status.SENT and _on_market(ctx.player) is True


def test_completed_transfer_is_never_undone(ctx, other_ctx):
    _put_on_market(ctx.player)
    offer = services.respond_to_offer(offer=_offer(other_ctx, ctx.player), actor=ctx.player.user, accept=True)
    assert offer.status == Status.COMPLETED
    _set_birth_date(ctx.player, None)

    assert not services.withdraw_ineligible_player(ctx.player.user)

    assert _status(offer) == Status.COMPLETED
    assert Membership.all_objects.get(pk=offer.new_membership_id).status == Membership.Status.PENDING


def test_csv_import_changing_the_birth_date_withdraws_the_player(ctx, other_ctx):
    _put_on_market(ctx.player)
    offer = _offer(other_ctx, ctx.player)
    young = _birth_date(ctx.club, "minor")
    content = f"email,prenom,nom,date_naissance\n{ctx.player.user.email},A,B,{young.isoformat()}\n"

    summary = clubs_services.import_players_from_csv(
        club=ctx.club, imported_by=ctx.president.user, csv_file=SimpleUploadedFile("j.csv", content.encode())
    )

    ctx.player.user.refresh_from_db()
    assert ctx.player.user.birth_date == young, summary
    assert _status(offer) == Status.CANCELLED and _on_market(ctx.player) is False
    entry = AuditLog.objects.get(action_type="mercato.transfer_offer.cancelled")
    assert entry.actor_id == ctx.president.user_id


@pytest.mark.parametrize("case", CASES)
def test_buying_club_learns_neither_age_nor_missing_date(ctx, other_ctx, case):
    _put_on_market(ctx.player)
    offer = _blocked_offer(ctx, other_ctx, ctx.player)
    _set_birth_date(ctx.player, _birth_date(ctx.club, case))
    services.withdraw_ineligible_player(ctx.player.user)
    buyer = client_for(other_ctx.president.user)

    listed = buyer.get(reverse("mercato:offer-club")).data["results"][0]
    detail = buyer.get(reverse("mercato:offer-detail", args=[offer.pk]))

    for data in (listed, detail.data):
        assert (data["status"], data["player"]["age"]) == ("cancelled", None)
        assert (data["debt_amount"], data["debt_checked_at"]) == (None, None)
    body = detail.content.decode()
    assert "majeur" not in body and "naissance" not in body


def test_buying_club_never_reads_the_age_of_an_excluded_player(ctx, other_ctx):
    _put_on_market(ctx.player)
    offer = services.respond_to_offer(offer=_offer(other_ctx, ctx.player), actor=ctx.player.user, accept=False)
    _set_birth_date(ctx.player, _birth_date(ctx.club, "minor"))
    url = reverse("mercato:offer-detail", args=[offer.pk])

    assert client_for(other_ctx.president.user).get(url).data["player"]["age"] is None
    assert client_for(ctx.player.user).get(url).data["player"]["age"] is not None


def test_accepting_a_stale_offer_cancels_it(ctx, other_ctx):
    _put_on_market(ctx.player)
    offer = _offer(other_ctx, ctx.player)
    _set_birth_date(ctx.player, _birth_date(ctx.club, "minor"))

    response = client_for(ctx.player.user).post(
        reverse("mercato:offer-respond", args=[offer.pk]), {"accept": True}, format="json"
    )

    assert response.status_code == status.HTTP_400_BAD_REQUEST
    assert "majeurs" in response.data["detail"]
    assert _status(offer) == Status.CANCELLED and _on_market(ctx.player) is False


def test_stale_blocked_transfer_is_cancelled_instead_of_completed(ctx, other_ctx):
    _put_on_market(ctx.player)
    offer = _blocked_offer(ctx, other_ctx, ctx.player)
    _set_birth_date(ctx.player, None)

    assert services.recheck_all_blocked_transfers() == 0

    assert _status(offer) == Status.CANCELLED
    assert Membership.all_objects.get(pk=ctx.player.pk).status == Membership.Status.ACTIVE


def _run_command(*args) -> str:
    out = io.StringIO()
    call_command("withdraw_ineligible_market_players", *args, stdout=out)
    return out.getvalue()


def test_command_simulates_by_default_then_applies_once(ctx, other_ctx):
    _put_on_market(ctx.player)
    offer = _offer(other_ctx, ctx.player)
    adult = make_member(ctx.club)
    _put_on_market(adult)
    _set_birth_date(ctx.player, None)
    entries = AuditLog.objects.count()

    simulated = _run_command()

    assert "Simulation" in simulated and "1 case(s)" in simulated and "1 offre(s)" in simulated
    assert _status(offer) == Status.SENT and _on_market(ctx.player) is True
    assert AuditLog.objects.count() == entries
    assert not get_user_model().objects.filter(email=SYSTEM_ACTOR_EMAIL).exists()

    applied = _run_command("--apply")

    assert "Appliqué : 1 case(s)" in applied and ctx.player.user.email not in applied
    assert _status(offer) == Status.CANCELLED and _on_market(ctx.player) is False
    assert _on_market(adult) is True
    entry = AuditLog.objects.get(action_type="mercato.transfer_offer.cancelled")
    assert entry.actor.email == SYSTEM_ACTOR_EMAIL
    assert "0 case(s)" in _run_command("--apply")
