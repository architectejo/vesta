"""Dates d'adhésion et bornes « pas dans le futur » dans le fuseau du club
(CDC 4.7) : à 23:30 UTC, un club à Kinshasa est déjà au lendemain. Le jour
choisi est une fin de mois, pour couvrir le mois du dû d'adhésion
(10.3 n° 100)."""

from __future__ import annotations

import datetime

import pytest
from django.core.files.uploadedfile import SimpleUploadedFile
from django.urls import reverse

from apps.accounts.tests.factories import TermsVersionFactory, UserFactory
from apps.clubs import club_creation, services
from apps.clubs.models import ClubSettings, Membership, MembershipApplication
from apps.clubs.serializers import ClubCreationInputSerializer
from apps.core.tests.clock import freeze_at_2330_utc
from apps.treasury.models import Due
from apps.sport.tests.conftest import client_for
from apps.treasury.tests.conftest import build_club_context
from apps.treasury.tests.factories import MembershipFeeTypeFactory

pytestmark = pytest.mark.django_db

UTC_DAY = datetime.date(2026, 3, 31)


@pytest.fixture
def today(monkeypatch):
    return freeze_at_2330_utc(monkeypatch, UTC_DAY)


@pytest.fixture
def ctx(today):
    return build_club_context()


def _recruit(ctx):
    MembershipFeeTypeFactory(club=ctx.club)
    return services.add_player_with_sponsor(
        club=ctx.club,
        email="recrue-minuit@example.com",
        first_name="Recrue",
        last_name="Minuit",
        added_by=ctx.president.user,
        sponsor=ctx.player,
        position=Membership.Position.MIDFIELDER,
    )


def test_manual_add_and_fee_due_use_the_club_date(ctx, today):
    membership, _application = _recruit(ctx)

    assert membership.joined_on == today
    due = Due.all_objects.get(membership=membership, contribution_type__is_membership_fee=True)
    assert (due.period, due.due_date) == (today, today)


def test_created_player_and_csv_import_use_the_club_date(ctx, today):
    created = services.create_or_update_player(
        club=ctx.club, email="direct@example.com", first_name="A", last_name="B", added_by=ctx.president.user
    )
    assert created.membership.joined_on == today

    csv_file = SimpleUploadedFile("j.csv", b"email,prenom,nom\nimport@example.com,C,D\n", content_type="text/csv")
    services.import_players_from_csv(club=ctx.club, imported_by=ctx.president.user, csv_file=csv_file)
    assert Membership.all_objects.get(club=ctx.club, user__email="import@example.com").joined_on == today


def test_cancelled_application_leaves_on_the_club_date(ctx, today):
    membership, application = _recruit(ctx)
    services.refuse_sponsor_application(application=application, sponsor_user=ctx.player.user, reason="Non.")
    services.cancel_membership_application(
        application=application,
        president_user=ctx.president.user,
        reason="Refus du parrain.",
        disposition=MembershipApplication.FeeDisposition.KEPT,
    )
    membership.refresh_from_db()
    assert membership.left_on == today


def _founder_fields(birth_date):
    return {
        "idempotency_key": "minuit-1",
        "name": "Club Minuit",
        "city": "Kinshasa",
        "country": "RD Congo",
        "currency": ClubSettings.Currency.USD,
        "timezone_name": "Africa/Kinshasa",
        "email": "fondateur-minuit@example.com",
        "first_name": "Jean",
        "last_name": "Fondateur",
        "position": Membership.Position.MIDFIELDER,
        "birth_date": birth_date,
        "terms_version_id": TermsVersionFactory().id,
    }


def test_club_founder_joins_on_the_club_date(today):
    result = club_creation.create_club_with_founder(**_founder_fields(None))
    assert Membership.all_objects.get(club=result.club).joined_on == today


def test_creation_birth_date_is_bounded_by_the_chosen_timezone(today):
    def errors(birth_date, timezone_name="Africa/Kinshasa"):
        data = {**_founder_fields(birth_date), "accept_terms": True, "timezone_name": timezone_name}
        serializer = ClubCreationInputSerializer(data=data)
        serializer.is_valid()
        return serializer.errors

    assert errors(today) == {}
    assert "birth_date" in errors(today + datetime.timedelta(days=1))
    assert "birth_date" in errors(today, timezone_name="UTC")


def _patch_birth_date(user, birth_date):
    return client_for(user).patch(
        reverse("accounts:profile-personal-info"),
        {"first_name": "A", "last_name": "B", "birth_date": birth_date.isoformat()},
        format="json",
    )


def test_profile_birth_date_is_bounded_by_the_active_club_date(ctx, today):
    assert _patch_birth_date(ctx.player.user, today).status_code == 200
    assert _patch_birth_date(ctx.player.user, today + datetime.timedelta(days=1)).status_code == 400


def test_profile_without_club_keeps_the_utc_bound(today):
    user = UserFactory()
    assert _patch_birth_date(user, UTC_DAY).status_code == 200
    assert _patch_birth_date(user, today).status_code == 400
