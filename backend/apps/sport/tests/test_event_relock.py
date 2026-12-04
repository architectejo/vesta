"""Durée d'un déverrouillage par le Superuser (CDC 4.7 ; 10.3 n° 186) :
jusqu'au re-verrouillage, au plus tard le minuit suivant (fuseau du club).
"""

from __future__ import annotations

import datetime
from zoneinfo import ZoneInfo

import pytest
from django.urls import reverse
from django.utils import timezone
from rest_framework import status
from rest_framework.test import APIClient
from rest_framework_simplejwt.tokens import RefreshToken

from apps.accounts.tests.factories import SuperuserFactory
from apps.audit.models import AuditLog
from apps.audit.services import GHOST_ACTOR_DISPLAY_NAME
from apps.core.tests.clock import club_today
from apps.licences.tests.factories import SupportSessionFactory
from apps.sport import services
from apps.sport.tests.conftest import build_sport_club_context, client_for
from apps.sport.tests.factories import MatchFactory, SessionFactory

pytestmark = pytest.mark.django_db

TZ = ZoneInfo("Africa/Kinshasa")


class Clock:
    def __init__(self, monkeypatch, now):
        self.now = now
        monkeypatch.setattr(timezone, "now", lambda: self.now)


@pytest.fixture
def clock(monkeypatch):
    return Clock(monkeypatch, datetime.datetime.combine(club_today(), datetime.time(14, 0), tzinfo=TZ))


def _past(ctx, clock, factory=SessionFactory):
    day = clock.now.date() - datetime.timedelta(days=3)
    return factory(club=ctx.club, event__club=ctx.club, event__season=ctx.season, event__event_date=day)


def _unlock(event, superuser=None):
    return services.unlock_event(event, superuser=superuser or SuperuserFactory(), reason="Correction demandée")


def _support_post(ctx, url_name, event, body=None, *, with_session=True):
    superuser = SuperuserFactory()
    headers = {"HTTP_AUTHORIZATION": f"Bearer {RefreshToken.for_user(superuser).access_token}"}
    if with_session:
        support = SupportSessionFactory(superuser=superuser, club=ctx.club, started_at=timezone.now())
        headers["HTTP_X_SUPPORT_SESSION"] = str(support.pk)
    return APIClient().post(reverse(url_name, args=[event.pk]), body or {}, **headers)


@pytest.mark.parametrize("factory", [SessionFactory, MatchFactory])
def test_unlock_expires_at_the_following_club_midnight(ctx, clock, factory):
    event = _past(ctx, clock, factory).event
    today = clock.now.date()
    clock.now = datetime.datetime.combine(today, datetime.time(23, 0), tzinfo=TZ)
    _unlock(event)
    midnight = datetime.datetime.combine(today + datetime.timedelta(days=1), datetime.time.min, tzinfo=TZ)
    assert services.get_unlock_expires_at(event) == midnight

    clock.now = midnight - datetime.timedelta(seconds=1)
    assert services.is_event_locked(event) is False
    services.ensure_event_writable(event, actor=ctx.coach.user)

    clock.now = midnight
    event.refresh_from_db()
    assert services.is_event_locked(event) is True
    assert services.get_unlock_expires_at(event) is None
    with pytest.raises(services.EventLockedError):
        services.ensure_event_writable(event, actor=ctx.coach.user)


def test_expiry_follows_the_club_timezone_not_utc(monkeypatch):
    ctx = build_sport_club_context(timezone_name="America/New_York")
    zone = ZoneInfo("America/New_York")
    today = club_today(ctx.club)
    clock = Clock(monkeypatch, datetime.datetime.combine(today, datetime.time(18, 0), tzinfo=zone))
    event = _past(ctx, clock).event
    _unlock(event)
    # 02:00 UTC le lendemain : encore le même jour à New York.
    clock.now = datetime.datetime.combine(today, datetime.time(22, 0), tzinfo=zone)
    assert services.is_event_locked(event) is False
    clock.now = datetime.datetime.combine(today + datetime.timedelta(days=1), datetime.time.min, tzinfo=zone)
    assert services.is_event_locked(event) is True


def test_unlock_of_today_event_does_not_keep_it_open_after_midnight(ctx, clock):
    session = SessionFactory(club=ctx.club, event__club=ctx.club, event__season=ctx.season)
    _unlock(session.event)
    clock.now += datetime.timedelta(days=1)
    assert services.is_event_locked(session.event) is True


@pytest.mark.parametrize("factory", [SessionFactory, MatchFactory])
def test_relock_closes_the_event_and_is_journalized(ctx, clock, factory):
    event = _past(ctx, clock, factory).event
    superuser = SuperuserFactory()
    _unlock(event, superuser)

    services.relock_event(event, superuser=superuser)

    event.refresh_from_db()
    assert (event.unlocked_by_id, event.unlocked_at, event.unlock_reason) == (None, None, "")
    assert services.is_event_locked(event) is True
    entry = AuditLog.objects.get(action_type="sport.event_relocked", object_id=str(event.pk))
    assert entry.actor_id == superuser.id
    assert entry.club_id == ctx.club.id
    assert entry.before["unlocked_by"] == superuser.id
    assert entry.before["unlock_reason"] == "Correction demandée"
    assert entry.after["unlocked_by"] is None


@pytest.mark.parametrize("role", ["president", "coach", "captain", "player"])
def test_relock_is_reserved_to_superuser(ctx, clock, role):
    event = _past(ctx, clock).event
    _unlock(event)
    user = getattr(ctx, role).user
    with pytest.raises(services.SportPermissionError):
        services.relock_event(event, superuser=user)
    response = client_for(user).post(reverse("sport:event-relock", args=[event.pk]))
    assert response.status_code == status.HTTP_403_FORBIDDEN
    event.refresh_from_db()
    assert services.is_event_locked(event) is False


@pytest.mark.parametrize("state", ["never", "relocked", "expired"])
def test_relock_refused_without_an_active_unlock(ctx, clock, state):
    event = _past(ctx, clock).event
    superuser = SuperuserFactory()
    if state != "never":
        _unlock(event, superuser)
    if state == "relocked":
        services.relock_event(event, superuser=superuser)
    if state == "expired":
        clock.now += datetime.timedelta(days=1)
    journal = AuditLog.objects.filter(action_type="sport.event_relocked")
    before = journal.count()
    with pytest.raises(services.SportValidationError, match="pas déverrouillé"):
        services.relock_event(event, superuser=superuser)
    assert journal.count() == before


def test_relock_api_in_support_session(ctx, clock):
    session = _past(ctx, clock)
    unlocked = _support_post(ctx, "sport:event-unlock", session.event, {"reason": "Demande du Président"})
    assert unlocked.status_code == status.HTTP_200_OK, unlocked.data
    assert unlocked.data["can_relock"] is True
    assert unlocked.data["unlock_expires_at"] is not None

    detail_url = reverse("sport:session-detail", args=[session.pk])
    for_coach = client_for(ctx.coach.user).get(detail_url).data
    assert for_coach["is_locked"] is False
    assert for_coach["can_relock"] is False
    # Ghost Mode : le club ne voit pas l'identité du Superuser.
    assert for_coach["unlocked_by"] == {"id": None, "name": GHOST_ACTOR_DISPLAY_NAME}

    response = _support_post(ctx, "sport:event-relock", session.event)
    assert response.status_code == status.HTTP_200_OK, response.data
    assert response.data["is_locked"] is True
    assert response.data["can_relock"] is False
    assert response.data["unlocked_by"] is None
    assert response.data["unlock_expires_at"] is None

    blocked = client_for(ctx.coach.user).post(
        reverse("sport:session-attendance-mark", args=[session.pk]),
        {"membership_id": ctx.player.pk, "arrived_at": clock.now.isoformat()},
        format="json",
    )
    assert blocked.status_code == status.HTTP_409_CONFLICT
    again = _support_post(ctx, "sport:event-relock", session.event)
    assert again.status_code == status.HTTP_400_BAD_REQUEST


def test_expired_unlock_is_no_longer_served(ctx, clock):
    session = _past(ctx, clock)
    _unlock(session.event)
    clock.now += datetime.timedelta(days=1)
    data = client_for(ctx.coach.user).get(reverse("sport:session-detail", args=[session.pk])).data
    assert data["is_locked"] is True
    assert (data["unlocked_by"], data["unlocked_at"], data["unlock_reason"]) == (None, None, "")
    assert data["unlock_expires_at"] is None


def test_relock_api_requires_a_support_session(ctx, clock):
    event = _past(ctx, clock).event
    _unlock(event)
    response = _support_post(ctx, "sport:event-relock", event, with_session=False)
    assert response.status_code == status.HTTP_403_FORBIDDEN
    assert "session de support" in response.data["detail"]


def test_relock_cannot_reach_another_club(ctx, other_ctx, clock):
    event = _past(other_ctx, clock).event
    _unlock(event)
    response = _support_post(ctx, "sport:event-relock", event)
    assert response.status_code == status.HTTP_404_NOT_FOUND
    event.refresh_from_db()
    assert services.is_event_locked(event) is False
    assert not AuditLog.objects.filter(action_type="sport.event_relocked").exists()
