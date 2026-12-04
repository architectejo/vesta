"""Dates du module médical dans le fuseau du club (CDC 4.7, 4.12) : à
23:30 UTC, un club à Kinshasa est déjà au lendemain."""

from __future__ import annotations

import datetime

import pytest

from apps.core.tests.clock import freeze_at_2330_utc
from apps.medical import services
from apps.medical.models import HealthRecord
from apps.notifications.models import Notification

pytestmark = pytest.mark.django_db

UTC_DAY = datetime.date(2026, 3, 10)
ONE_DAY = datetime.timedelta(days=1)


@pytest.fixture
def today(monkeypatch):
    return freeze_at_2330_utc(monkeypatch, UTC_DAY)


@pytest.fixture
def injury(today, ctx):
    services.give_processing_consent(membership=ctx.player, actor=ctx.player.user)
    return services.report_injury(membership=ctx.player, actor=ctx.captain.user, circumstances="Entorse.")


def test_followup_dated_club_today_is_accepted(ctx, today, injury):
    followup = services.add_injury_followup(
        injury=injury, actor=ctx.doctor.user, entry_date=today, note="RAS", new_return_date=today
    )
    assert followup.entry_date == today
    with pytest.raises(services.MedicalValidationError, match="futur"):
        services.add_injury_followup(injury=injury, actor=ctx.doctor.user, entry_date=today + ONE_DAY, note="RAS")
    with pytest.raises(services.MedicalValidationError, match="passé"):
        services.add_injury_followup(
            injury=injury, actor=ctx.doctor.user, entry_date=today, note="RAS", new_return_date=UTC_DAY
        )


def test_dates_before_the_club_report_date_are_refused(ctx, today, injury):
    with pytest.raises(services.MedicalValidationError, match="avant la blessure"):
        services.add_injury_followup(injury=injury, actor=ctx.doctor.user, entry_date=UTC_DAY, note="RAS")
    with pytest.raises(services.MedicalValidationError, match="avant la blessure"):
        services.complete_injury_report(injury=injury, actor=ctx.doctor.user, return_date=UTC_DAY)
    with pytest.raises(services.MedicalValidationError, match="avant la blessure"):
        services.declare_injury_return(injury=injury, actor=ctx.doctor.user, return_date=UTC_DAY)


def test_return_declared_on_club_today_is_accepted(ctx, today, injury):
    with pytest.raises(services.MedicalValidationError, match="futur"):
        services.declare_injury_return(injury=injury, actor=ctx.doctor.user, return_date=today + ONE_DAY)
    services.declare_injury_return(injury=injury, actor=ctx.doctor.user, return_date=today)
    assert services.get_health_record(ctx.player).fitness_status == HealthRecord.FitnessStatus.FIT


def test_fitness_return_date_is_bounded_by_club_today(ctx, today):
    unfit = HealthRecord.FitnessStatus.UNFIT
    with pytest.raises(services.MedicalValidationError, match="passé"):
        services.update_fitness(membership=ctx.player, actor=ctx.doctor.user, status=unfit, return_date=UTC_DAY)
    record = services.update_fitness(membership=ctx.player, actor=ctx.doctor.user, status=unfit, return_date=today)
    assert record.fitness_return_date == today


def test_coach_notification_carries_the_club_date(ctx, today, injury):
    message = Notification.objects.get(
        recipient=ctx.coach.user, event_type=Notification.EventType.INJURY_DECLARED
    ).body
    assert "11 mars 2026" in message
