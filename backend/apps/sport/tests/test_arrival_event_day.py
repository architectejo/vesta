"""Heure d'arrivée dans la journée de l'événement, au pointage unitaire et à
la correction, quel que soit le rôle (CDC 4.7, 4.8 ; 10.3 n° 194).

Heure simulée : 10:00 (fuseau du club) le jour de l'événement.
"""

from __future__ import annotations

import datetime
import uuid
from zoneinfo import ZoneInfo

import pytest
from django.urls import reverse
from rest_framework import status

from apps.accounts.tests.factories import SuperuserFactory
from apps.audit.models import AuditLog
from apps.sport import services
from apps.sport.models import Attendance, TeamAssignment
from apps.sport.tests.conftest import client_for
from apps.sport.tests.factories import MatchFactory, SessionFactory

pytestmark = pytest.mark.django_db

TZ = ZoneInfo("Africa/Kinshasa")
MESSAGE = "L'heure doit être comprise dans la journée de la séance."


def _at(day, hour, minute=0):
    return datetime.datetime.combine(day, datetime.time(hour, minute), tzinfo=TZ)


@pytest.fixture(params=["session", "match"])
def target(request, ctx, monkeypatch):
    factory = SessionFactory if request.param == "session" else MatchFactory
    obj = factory(club=ctx.club, event__club=ctx.club, event__season=ctx.season)
    now = _at(obj.event.event_date, 10)
    monkeypatch.setattr(services.timezone, "now", lambda: now)
    return request.param, obj


def _mark(kind, obj, membership, arrived_at, actor):
    function = services.mark_arrival if kind == "session" else services.mark_match_arrival
    return function(**{kind: obj}, membership=membership, arrived_at=arrived_at, marked_by=actor)


def _post(user, kind, obj, membership, arrived_at, **extra):
    url = reverse(f"sport:{kind}-attendance-mark", args=[obj.pk])
    body = {"membership_id": membership.pk, "arrived_at": arrived_at.isoformat(), **extra}
    return client_for(user).post(url, body, format="json")


def _previous_evening(obj):
    return _at(obj.event.event_date, 0) - datetime.timedelta(minutes=1)


@pytest.mark.parametrize("role", ["coach", "captain", "president"])
def test_api_refuses_another_day_for_every_role(ctx, target, role):
    kind, obj = target
    response = _post(getattr(ctx, role).user, kind, obj, ctx.player, _previous_evening(obj))
    assert response.status_code == status.HTTP_400_BAD_REQUEST
    assert response.data["detail"] == MESSAGE
    assert not Attendance.all_objects.filter(club=ctx.club).exists()
    assert not TeamAssignment.all_objects.filter(club=ctx.club).exists()
    assert not AuditLog.objects.filter(action_type__startswith="sport.attendance").exists()


def test_superuser_is_bound_by_the_event_day_too(ctx, target):
    kind, obj = target
    with pytest.raises(services.SportValidationError, match=MESSAGE):
        _mark(kind, obj, ctx.player, _previous_evening(obj), SuperuserFactory())


def test_day_is_the_one_of_the_club_timezone(ctx, target):
    kind, obj = target
    # 00:00 à Kinshasa = 23:00 UTC la veille : bien le jour de l'événement.
    arrived = _at(obj.event.event_date, 0).astimezone(datetime.timezone.utc)
    assert arrived.date() != obj.event.event_date
    assert _mark(kind, obj, ctx.player, arrived, ctx.coach.user).arrived_at == arrived


def test_event_of_another_day_cannot_be_marked_with_today(ctx, target):
    kind, obj = target
    obj.event.event_date += datetime.timedelta(days=1)
    obj.event.save()
    with pytest.raises(services.SportValidationError, match=MESSAGE):
        _mark(kind, obj, ctx.player, services.timezone.now(), ctx.coach.user)


def test_offline_sync_refuses_another_day(ctx, target):
    kind, obj = target
    when = _previous_evening(obj)
    response = _post(
        ctx.coach.user, kind, obj, ctx.player, when,
        client_uuid=str(uuid.uuid4()), client_recorded_at=when.isoformat(),
    )
    assert response.status_code == status.HTTP_400_BAD_REQUEST
    assert not Attendance.all_objects.filter(club=ctx.club).exists()


def test_replay_of_a_recorded_client_uuid_stays_idempotent(ctx, target):
    """Un pointage déjà enregistré (y compris avant la règle, avec une heure
    d'un autre jour) est rendu tel quel au renvoi, sans erreur ni doublon."""

    kind, obj = target
    client_uuid = uuid.uuid4()
    old_time = _previous_evening(obj)
    Attendance.all_objects.create(
        club=ctx.club, event=obj.event, membership=ctx.player, status=Attendance.Status.PRESENT,
        arrived_at=old_time, marked_by=ctx.coach.user, client_uuid=client_uuid, client_recorded_at=old_time,
    )
    response = _post(ctx.coach.user, kind, obj, ctx.player, old_time, client_uuid=str(client_uuid))
    assert response.status_code == status.HTTP_201_CREATED, response.data
    assert Attendance.all_objects.filter(club=ctx.club).count() == 1


def test_correction_refuses_another_day_and_accepts_the_event_day(ctx, target):
    kind, obj = target
    day = obj.event.event_date
    attendance = _mark(kind, obj, ctx.player, _at(day, 7), ctx.coach.user)
    url = reverse("sport:attendance-correction", args=[attendance.pk])
    client = client_for(ctx.coach.user)

    refused = client.patch(url, {"arrived_at": _previous_evening(obj).isoformat()}, format="json")
    assert refused.status_code == status.HTTP_400_BAD_REQUEST
    assert refused.data["detail"] == MESSAGE
    attendance.refresh_from_db()
    assert attendance.arrived_at == _at(day, 7)

    # Match : heure limite = coup d'envoi (15:00), séance : 08:00.
    accepted = client.patch(url, {"arrived_at": _at(day, 9).isoformat()}, format="json")
    assert accepted.status_code == status.HTTP_200_OK, accepted.data
    assert accepted.data["status"] == ("late_absent" if kind == "session" else "present")


def test_correction_of_another_club_is_not_found(ctx, other_ctx, target):
    kind, obj = target
    attendance = _mark(kind, obj, ctx.player, _at(obj.event.event_date, 7), ctx.coach.user)
    response = client_for(other_ctx.coach.user).patch(
        reverse("sport:attendance-correction", args=[attendance.pk]),
        {"arrived_at": _at(obj.event.event_date, 9).isoformat()},
        format="json",
    )
    assert response.status_code == status.HTTP_404_NOT_FOUND
