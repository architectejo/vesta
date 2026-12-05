"""Qui lit le motif d'une absence excusée (décision du client du
04/12/2026 ; CDC 4.7, 10.3 n° 200) : seuls le joueur concerné et le Médecin
du club. Les autres, Coach compris, ne reçoivent rien, « Voyage » et
« Autre » compris."""

import datetime
from unittest import mock
from zoneinfo import ZoneInfo

import pytest
from django.urls import reverse
from rest_framework import status

from apps.audit.models import AuditLog
from apps.clubs.models import MembershipRole
from apps.core.tests.clock import club_today
from apps.sport import services
from apps.sport.tests.conftest import build_sport_club_context, client_for, make_member
from apps.sport.tests.factories import MatchFactory, SessionFactory

pytestmark = pytest.mark.django_db

SECRET = "entorse du genou"

OTHER_VIEWERS = (
    "coach", "assistant_coach", "captain", "president", "vice_president",
    "sports_director", "treasurer", "steward", "teammate",
)


def _viewer(ctx, name):
    if name == "teammate":
        return make_member(ctx.club)
    extra = {
        "assistant_coach": MembershipRole.Role.ASSISTANT_COACH,
        "treasurer": MembershipRole.Role.TREASURER,
        "steward": MembershipRole.Role.STEWARD,
    }
    if name in extra:
        return make_member(ctx.club, roles=[extra[name]])
    return getattr(ctx, name)


def _event(ctx, factory):
    return factory(club=ctx.club, event__club=ctx.club, event__season=ctx.season, event__event_date=club_today(ctx.club))


def _excused(ctx, factory, membership, code="injured", detail=SECRET):
    obj = _event(ctx, factory)
    services.excuse_absences_bulk(
        event=obj.event, items=[{"membership_id": membership.pk}], actor=ctx.coach.user,
        reason_code=code, reason_detail=detail,
    )
    return obj


def _read_urls(factory, obj):
    if factory is SessionFactory:
        return [
            reverse("sport:session-detail", args=[obj.pk]),
            reverse("sport:session-stats", args=[obj.pk]),
            reverse("sport:locker-room"),
        ]
    return [reverse("sport:match-detail", args=[obj.pk]), reverse("sport:locker-room")]


def _reasons(data, membership_id):
    """Tous les motifs servis pour ce joueur, à n'importe quelle profondeur."""

    found = []
    if isinstance(data, dict):
        if data.get("membership_id") == membership_id and "excused_reason" in data:
            found.append(data["excused_reason"])
        for key, value in data.items():
            if key == "excused_list":
                found += [item["reason"] for item in value if item["membership_id"] == membership_id]
            found += _reasons(value, membership_id)
    elif isinstance(data, list):
        for value in data:
            found += _reasons(value, membership_id)
    return found


@pytest.mark.parametrize("factory", [SessionFactory, MatchFactory])
@pytest.mark.parametrize("name", OTHER_VIEWERS)
@pytest.mark.parametrize(
    ("code", "detail"),
    [("injured", SECRET), ("travel", SECRET), ("other", SECRET), ("travel", "")],
)
def test_other_roles_read_no_reason_at_all(ctx, factory, name, code, detail):
    obj = _excused(ctx, factory, ctx.player, code, detail)
    client = client_for(_viewer(ctx, name).user)
    served = []
    for url in _read_urls(factory, obj):
        response = client.get(url)
        assert response.status_code == status.HTTP_200_OK, response.data
        body = response.content.decode()
        assert not any(word in body for word in (SECRET, "Blessé", "Voyage", "Autre")), url
        reasons = _reasons(response.data, ctx.player.pk)
        assert all(reason == "" for reason in reasons), (url, reasons)
        served += reasons
    assert served  # le motif filtré a bien été contrôlé quelque part
    detail_row = client.get(_read_urls(factory, obj)[0]).data["attendances"][0]
    assert (detail_row["status"], detail_row["excused_reason"]) == ("excused_absent", "")


@pytest.mark.parametrize("factory", [SessionFactory, MatchFactory])
@pytest.mark.parametrize("name", ["player", "doctor"])
def test_concerned_player_and_doctor_read_everything(ctx, factory, name):
    obj = _excused(ctx, factory, ctx.player)
    client = client_for(getattr(ctx, name).user)
    urls = _read_urls(factory, obj)
    assert client.get(urls[0]).data["attendances"][0]["excused_reason"] == f"Blessé : {SECRET}"
    if factory is SessionFactory:
        stats = client.get(urls[1])
        # Les statistiques ne servent que le libellé fermé, jamais la précision.
        assert _reasons(stats.data, ctx.player.pk) == ["Blessé"]
        assert SECRET not in stats.content.decode()


def test_free_text_reason_is_not_served_to_others(ctx):
    session = _event(ctx, SessionFactory)
    url = reverse("sport:session-attendance-excuse", args=[session.pk])
    # La saisie est inchangée ; le Coach ne relit pas le texte dans la réponse.
    response = client_for(ctx.coach.user).post(url, {"membership_id": ctx.player.pk, "reason": SECRET})
    assert response.status_code == status.HTTP_200_OK, response.data
    assert (response.data["status"], response.data["excused_reason"]) == ("excused_absent", "")
    assert session.event.attendances.get().excused_reason == SECRET
    detail = reverse("sport:session-detail", args=[session.pk])
    assert SECRET not in client_for(ctx.president.user).get(detail).content.decode()
    assert client_for(ctx.doctor.user).get(detail).data["attendances"][0]["excused_reason"] == SECRET


@pytest.mark.parametrize("factory", [SessionFactory, MatchFactory])
def test_pointing_responses_are_filtered(ctx, factory):
    obj = _excused(ctx, factory, ctx.player)
    name = "sport:session-attendance-bulk" if factory is SessionFactory else "sport:match-attendance-bulk"
    response = client_for(ctx.captain.user).post(
        reverse(name, args=[obj.pk]), {"action": "arrive", "items": [{"membership_id": ctx.player.pk}]}, format="json"
    )
    assert response.status_code == status.HTTP_200_OK, response.data
    result = response.data["results"][0]
    assert result["outcome"] == "skipped"
    assert result["attendance"]["excused_reason"] == ""
    assert SECRET not in response.content.decode()


def test_doctor_of_another_club_reads_nothing_more(ctx):
    other = build_sport_club_context()
    reason = f"Blessé : {SECRET}"
    assert (
        services.visible_excuse_reason(
            reason, viewer=other.doctor.user, concerned_user_id=ctx.player.user_id, club=ctx.club
        )
        == ""
    )
    session = _excused(ctx, SessionFactory, ctx.player)
    response = client_for(other.doctor.user).get(reverse("sport:session-detail", args=[session.pk]))
    assert response.status_code == status.HTTP_404_NOT_FOUND


@pytest.mark.parametrize("sent", ["Voyage", "Blessé", "Blessé : cheville"])
def test_a_new_reason_replaces_the_previous_one(ctx, sent):
    session = _excused(ctx, SessionFactory, ctx.player)
    url = reverse("sport:session-attendance-excuse", args=[session.pk])

    response = client_for(ctx.coach.user).post(url, {"membership_id": ctx.player.pk, "reason": sent})

    assert response.status_code == status.HTTP_200_OK, response.data
    assert (response.data["status"], response.data["excused_reason"]) == ("excused_absent", "")
    assert session.event.attendances.get().excused_reason == sent


@pytest.mark.parametrize("body", [{}, {"reason": ""}, {"reason": "   "}])
@pytest.mark.parametrize("already_excused", [False, True])
def test_excuse_without_reason_is_refused(ctx, body, already_excused):
    session = (
        _excused(ctx, SessionFactory, ctx.player) if already_excused else _event(ctx, SessionFactory)
    )
    url = reverse("sport:session-attendance-excuse", args=[session.pk])

    response = client_for(ctx.coach.user).post(url, {"membership_id": ctx.player.pk, **body}, format="json")

    assert response.status_code == status.HTTP_400_BAD_REQUEST
    assert response.data["detail"] == "Choisissez un motif."
    stored = list(session.event.attendances.values_list("excused_reason", flat=True))
    assert stored == ([f"Blessé : {SECRET}"] if already_excused else [])


@pytest.mark.parametrize("factory", [SessionFactory, MatchFactory])
@pytest.mark.parametrize("late", [False, True])
def test_correcting_to_an_arrival_clears_the_reason(ctx, factory, late):
    obj = _excused(ctx, factory, ctx.player)
    attendance = obj.event.attendances.get()
    cutoff = obj.late_arrival_cutoff if factory is SessionFactory else obj.kickoff_time
    tz = ZoneInfo(ctx.club.settings.timezone)
    limit = datetime.datetime.combine(obj.event.event_date, cutoff, tzinfo=tz)
    arrived_at = limit + datetime.timedelta(minutes=5) if late else limit - datetime.timedelta(minutes=5)

    with mock.patch("django.utils.timezone.now", return_value=arrived_at + datetime.timedelta(minutes=1)):
        services.correct_arrival_time(attendance=attendance, new_arrived_at=arrived_at, actor=ctx.coach.user)

    attendance.refresh_from_db()
    assert attendance.status == ("late_absent" if late else "present")
    assert attendance.excused_reason == ""
    entry = AuditLog.objects.filter(action_type="sport.attendance_corrected").latest("id")
    assert SECRET not in str(entry.before) + str(entry.after)


def test_a_leftover_reason_is_not_served_outside_an_excused_absence(ctx):
    session = _excused(ctx, SessionFactory, ctx.player)
    session.event.attendances.update(status="present")
    url = reverse("sport:session-detail", args=[session.pk])

    assert client_for(ctx.player.user).get(url).data["attendances"][0]["excused_reason"] == ""
