"""Date du jour vue par le club, pour les tests et les factories.

L'application date « aujourd'hui » dans le fuseau du club (CDC 4.7).
``timezone.now().date()`` renvoie la date UTC : entre 23:00 et 00:00 UTC,
un club à Kinshasa (UTC+1) est déjà au lendemain, et un évènement daté en
UTC est considéré comme verrouillé depuis minuit.
"""

from __future__ import annotations

import datetime
from zoneinfo import ZoneInfo

from django.utils import timezone

from apps.clubs.models import ClubSettings

DEFAULT_CLUB_TIMEZONE = "Africa/Kinshasa"


def club_today(club=None) -> datetime.date:
    """Date du jour dans le fuseau de ``club`` ; sans club, ou si ses
    paramètres ne sont pas encore créés, dans celui des clubs de test."""

    tz_name = None
    if club is not None and club.pk is not None:
        tz_name = ClubSettings.objects.filter(club_id=club.pk).values_list("timezone", flat=True).first()
    return timezone.now().astimezone(ZoneInfo(tz_name or DEFAULT_CLUB_TIMEZONE)).date()


def freeze_at_2330_utc(monkeypatch, utc_day: datetime.date) -> datetime.date:
    """Fige ``timezone.now`` à 23:30 UTC le ``utc_day`` et renvoie la date
    d'un club à Kinshasa à cet instant : le lendemain."""

    instant = datetime.datetime.combine(utc_day, datetime.time(23, 30), tzinfo=datetime.timezone.utc)
    monkeypatch.setattr(timezone, "now", lambda: instant)
    return utc_day + datetime.timedelta(days=1)
