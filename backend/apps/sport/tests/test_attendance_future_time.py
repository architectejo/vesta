"""Pointage unitaire : aucune heure d'arrivée dans le futur (CDC 4.7, « un
appui sur Arrivé enregistre l'heure exacte »), à la marge d'horloge près.

Heure simulée : 07:30 (fuseau du club) le jour de l'événement.
"""

from __future__ import annotations

import datetime
import uuid
from zoneinfo import ZoneInfo

import pytest
from django.urls import reverse
from rest_framework import status

from apps.audit.models import AuditLog
from apps.sport import services
from apps.sport.models import Attendance, TeamAssignment
from apps.sport.tests.conftest import client_for
from apps.sport.tests.factories import MatchFactory, SessionFactory

pytestmark = pytest.mark.django_db

TZ = ZoneInfo("Africa/Kinshasa")
MESSAGE = "L'heure ne peut pas être dans le futur."


@pytest.fixture(params=["session", "match"])
def target(request, ctx, monkeypatch):
    factory = SessionFactory if request.param == "session" else MatchFactory
    obj = factory(club=ctx.club, event__club=ctx.club, event__season=ctx.season)
    now = datetime.datetime.combine(obj.event.event_date, datetime.time(7, 30), tzinfo=TZ)
    monkeypatch.setattr(services.timezone, "now", lambda: now)
    return request.param, obj, now


def _mark(kind, obj, membership, arrived_at, actor, **extra):
    function = services.mark_arrival if kind == "session" else services.mark_match_arrival
    return function(**{kind: obj}, membership=membership, arrived_at=arrived_at, marked_by=actor, **extra)


def _post(ctx, kind, obj, arrived_at, **extra):
    url = reverse(f"sport:{kind}-attendance-mark", args=[obj.pk])
    body = {"membership_id": ctx.player.pk, "arrived_at": arrived_at.isoformat(), **extra}
    return client_for(ctx.coach.user).post(url, body, format="json")


def _nothing_recorded(ctx):
    assert not Attendance.all_objects.filter(club=ctx.club).exists()
    assert not TeamAssignment.all_objects.filter(club=ctx.club).exists()
    assert not AuditLog.objects.filter(action_type__startswith="sport.attendance").exists()


@pytest.mark.parametrize("ahead", [datetime.timedelta(minutes=2, seconds=1), datetime.timedelta(hours=3)])
def test_service_refuses_a_future_arrival(ctx, target, ahead):
    kind, obj, now = target
    with pytest.raises(services.SportValidationError) as error:
        _mark(kind, obj, ctx.player, now + ahead, ctx.coach.user)
    assert str(error.value) == MESSAGE
    _nothing_recorded(ctx)


def test_service_tolerates_a_slightly_fast_device_clock(ctx, target):
    kind, obj, now = target
    arrived = now + services.ARRIVAL_CLOCK_TOLERANCE
    assert _mark(kind, obj, ctx.player, arrived, ctx.coach.user).arrived_at == arrived


@pytest.mark.parametrize("role", ["coach", "captain", "president"])
def test_api_refuses_a_future_arrival(ctx, target, role):
    kind, obj, now = target
    url = reverse(f"sport:{kind}-attendance-mark", args=[obj.pk])
    body = {"membership_id": ctx.player.pk, "arrived_at": (now + datetime.timedelta(minutes=10)).isoformat()}
    response = client_for(getattr(ctx, role).user).post(url, body, format="json")
    assert response.status_code == status.HTTP_400_BAD_REQUEST
    assert MESSAGE in str(response.data)
    _nothing_recorded(ctx)


def test_offline_sync_refuses_a_future_device_time(ctx, target):
    kind, obj, now = target
    later = now + datetime.timedelta(hours=1)
    response = _post(ctx, kind, obj, later, client_uuid=str(uuid.uuid4()), client_recorded_at=later.isoformat())
    assert response.status_code == status.HTTP_400_BAD_REQUEST
    assert MESSAGE in str(response.data)
    _nothing_recorded(ctx)


def test_offline_sync_keeps_the_past_device_time_and_stays_idempotent(ctx, target, monkeypatch):
    kind, obj, now = target
    recorded = now - datetime.timedelta(minutes=20)
    extra = {"client_uuid": str(uuid.uuid4()), "client_recorded_at": recorded.isoformat()}
    first = _post(ctx, kind, obj, recorded, **extra)
    assert first.status_code == status.HTTP_201_CREATED, first.data
    assert Attendance.all_objects.get(club=ctx.club).arrived_at == recorded

    # Un renvoi du même pointage rend l'existant, même si l'horloge du
    # serveur a été recalée entre-temps.
    monkeypatch.setattr(services.timezone, "now", lambda: recorded - datetime.timedelta(minutes=5))
    replay = _post(ctx, kind, obj, recorded, **extra)
    assert replay.status_code == status.HTTP_201_CREATED, replay.data
    assert Attendance.all_objects.filter(club=ctx.club).count() == 1


def test_correction_refuses_a_future_time(ctx, monkeypatch):
    session = SessionFactory(club=ctx.club, event__club=ctx.club, event__season=ctx.season)
    now = datetime.datetime.combine(session.event.event_date, datetime.time(7, 30), tzinfo=TZ)
    monkeypatch.setattr(services.timezone, "now", lambda: now)
    attendance = _mark("session", session, ctx.player, now, ctx.coach.user)
    url = reverse("sport:attendance-correction", args=[attendance.pk])

    response = client_for(ctx.coach.user).patch(
        url, {"arrived_at": (now + datetime.timedelta(hours=1)).isoformat()}, format="json"
    )

    assert response.status_code == status.HTTP_400_BAD_REQUEST
    assert MESSAGE in str(response.data)
    attendance.refresh_from_db()
    assert attendance.arrived_at == now
