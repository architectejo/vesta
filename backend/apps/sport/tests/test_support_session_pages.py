"""Pages de séance et de match pendant une session de support (CDC 4.7, 4.18,
5.4) : ce que l'API annonce au Superuser doit correspondre à ce qu'elle
autorise.
"""

from __future__ import annotations

import datetime

import pytest
from django.urls import reverse
from django.utils import timezone
from rest_framework import status
from rest_framework.test import APIClient
from rest_framework_simplejwt.tokens import RefreshToken

from apps.accounts.tests.factories import SuperuserFactory
from apps.audit.models import AuditLog
from apps.core.tests.clock import club_today
from apps.licences.tests.factories import SupportSessionFactory
from apps.sport import performance, services
from apps.sport.models import MatchGoal, MatchSheet, PerformanceResult
from apps.sport.tests.conftest import client_for
from apps.sport.tests.factories import MatchFactory, SessionFactory
from apps.sport.tests.stats_helpers import make_session, point

pytestmark = pytest.mark.django_db


def _support_client(club) -> APIClient:
    superuser = SuperuserFactory()
    support = SupportSessionFactory(superuser=superuser, club=club, started_at=timezone.now())
    client = APIClient()
    client.credentials(
        HTTP_AUTHORIZATION=f"Bearer {RefreshToken.for_user(superuser).access_token}",
        HTTP_X_SUPPORT_SESSION=str(support.pk),
    )
    return client


def _past(ctx, factory):
    day = club_today() - datetime.timedelta(days=3)
    return factory(club=ctx.club, event__club=ctx.club, event__season=ctx.season, event__event_date=day)


@pytest.mark.parametrize(
    ("factory", "detail", "mark"),
    [
        (SessionFactory, "sport:session-detail", "sport:session-attendance-mark"),
        (MatchFactory, "sport:match-detail", "sport:match-attendance-mark"),
    ],
)
def test_support_view_offers_unlock_but_no_attendance_action(ctx, factory, detail, mark):
    event = _past(ctx, factory).event
    client = _support_client(ctx.club)
    url = reverse(detail, args=[event.pk])

    locked = client.get(url)
    assert locked.status_code == status.HTTP_200_OK, locked.data
    assert (locked.data["can_unlock"], locked.data["can_relock"]) == (True, False)
    assert locked.data["club_timezone"] == "Africa/Kinshasa"

    unlocked = client.post(reverse("sport:event-unlock", args=[event.pk]), {"reason": "Demande du Président"})
    assert unlocked.status_code == status.HTTP_200_OK, unlocked.data

    after = client.get(url).data
    assert (after["can_unlock"], after["can_relock"]) == (False, True)
    assert after["capabilities"] == {
        "can_bulk_mark": False,
        "can_bulk_excuse": False,
        "can_set_arrival_time": False,
    }
    refused = client.post(reverse(mark, args=[event.pk]), {"membership_id": ctx.player.pk})
    assert refused.status_code == status.HTTP_403_FORBIDDEN


@pytest.mark.parametrize("factory", [SessionFactory, MatchFactory])
def test_support_session_never_receives_the_excuse_reason(ctx, factory):
    """CLAUDE.md règle n° 11 ; 10.2 n° 137, 10.3 n° 198."""

    event = factory(club=ctx.club, event__club=ctx.club, event__season=ctx.season, event__event_date=club_today()).event
    services.excuse_absences_bulk(
        event=event,
        items=[{"membership_id": ctx.player.pk}],
        actor=ctx.coach.user,
        reason_code="injured",
        reason_detail="entorse du genou",
    )
    client = _support_client(ctx.club)
    name = "sport:session-detail" if factory is SessionFactory else "sport:match-detail"
    urls = [reverse(name, args=[event.pk]), reverse("sport:locker-room")]
    if factory is SessionFactory:
        urls.append(reverse("sport:session-stats", args=[event.pk]))

    for url in urls:
        response = client.get(url)
        assert response.status_code == status.HTTP_200_OK, response.data
        body = response.content.decode()
        assert "Blessé" not in body and "entorse" not in body, url
    detail = client.get(urls[0]).data["attendances"][0]
    assert (detail["status"], detail["excused_reason"]) == ("excused_absent", "")

    # Le joueur concerné lit toujours son motif.
    for_player = client_for(ctx.player.user).get(urls[0]).data["attendances"][0]
    assert for_player["excused_reason"] == "Blessé : entorse du genou"


def test_journal_does_not_serve_the_excuse_reason(ctx):
    event = SessionFactory(club=ctx.club, event__club=ctx.club, event__season=ctx.season, event__event_date=club_today()).event
    services.excuse_absences_bulk(
        event=event, items=[{"membership_id": ctx.player.pk}], actor=ctx.coach.user, reason_code="injured"
    )
    entry = AuditLog.objects.get(action_type="sport.attendance_marked")
    response = _support_client(ctx.club).get(reverse("audit:log-detail", args=[entry.pk]))

    assert response.status_code == status.HTTP_200_OK, response.data
    assert response.data["after"]["reason_code"] == ""
    assert response.data["after"]["status"] == "excused_absent"
    assert "injured" not in response.content.decode()
    # L'entrée enregistrée reste intacte (journal en ajout seul).
    entry.refresh_from_db()
    assert entry.after["reason_code"] == "injured"


def test_support_unlocks_and_club_officers_correct(ctx):
    """CDC 4.7, 10.3 n° 198 (décision du client du 04/12/2026) : le Superuser
    déverrouille et re-verrouille, il ne corrige jamais lui-même."""

    session = _past(ctx, SessionFactory)
    event = session.event
    client = _support_client(ctx.club)
    assert client.post(reverse("sport:event-unlock", args=[event.pk]), {"reason": "Demande"}).status_code == 200

    player = {"membership_id": ctx.player.pk}
    writes = [
        (client.patch, "sport:session-detail", session.pk, {}),
        (client.post, "sport:session-attendance-excuse", session.pk, {**player, "reason": "Voyage"}),
        (client.post, "sport:session-attendance-bulk", session.pk, {"action": "arrive", "items": [player]}),
        (client.post, "sport:team-assignment", session.pk, {**player, "team": "A"}),
        (client.post, "sport:event-incidents", event.pk, player),
        (client.post, "sport:event-evaluations", event.pk, player),
        (client.post, "sport:session-attendance-mark", session.pk, player),
        # Terrain du vestiaire : formation et placement d'équipe.
        (client.post, "sport:session-team-formation", session.pk, {"team": "A", "formation": "4-3-3"}),
        (client.post, "sport:session-team-placement", session.pk, {**player, "team": "A"}),
        (client.post, "sport:event-performance-results-bulk", event.pk, {}),
    ]
    for method, name, pk, body in writes:
        assert method(reverse(name, args=[pk]), body, format="json").status_code == status.HTTP_403_FORBIDDEN, name

    coach = client_for(ctx.coach.user)
    excuse = reverse("sport:session-attendance-excuse", args=[session.pk])
    assert coach.post(excuse, {**player, "reason": "Voyage"}).status_code == status.HTTP_200_OK
    assert client.post(reverse("sport:event-relock", args=[event.pk])).status_code == status.HTTP_200_OK
    assert coach.post(excuse, {**player, "reason": "Autre"}).status_code == status.HTTP_409_CONFLICT


def test_support_never_writes_on_an_unlocked_match_or_measure(ctx):
    """Score, composition, buts, pointage, modification du match et mesures
    (CDC 4.7, 10.3 n° 198)."""

    match = _past(ctx, MatchFactory)
    sheet = MatchSheet.all_objects.create(
        club=ctx.club, match=match, score_home=1, score_away=0, filled_by=ctx.coach.user, filled_at=timezone.now()
    )
    goal = MatchGoal.all_objects.create(
        club=ctx.club, match_sheet=sheet, scorer_membership=ctx.player, created_by=ctx.coach.user
    )
    session = make_session(ctx)
    point(ctx, session, ctx.player)
    test = performance.create_performance_test(
        club=ctx.club, actor=ctx.coach.user, data={"name": "Sprint 30 m", "kind": "timed_distance", "distance_m": "30"}
    )
    performance.record_results(
        event=session.event, test=test, method="manual", actor=ctx.coach.user,
        items=[{"membership_id": ctx.player.pk, "time_ms": 4500}],
    )
    result = PerformanceResult.all_objects.get(club=ctx.club)
    client = _support_client(ctx.club)
    assert client.post(reverse("sport:event-unlock", args=[match.event.pk]), {"reason": "Demande"}).status_code == 200
    player = {"membership_id": ctx.player.pk}

    writes = [
        (client.patch, "sport:match-detail", [match.pk], {}),
        (client.post, "sport:match-score", [match.pk], {"score_home": 3, "score_away": 0}),
        (client.post, "sport:match-publish-result", [match.pk], {}),
        (client.post, "sport:match-composition-add", [match.pk], player),
        (client.post, "sport:match-composition-publish", [match.pk], {}),
        (client.delete, "sport:match-composition-remove", [match.pk, ctx.player.pk], {}),
        (client.post, "sport:match-goal-list", [match.pk], player),
        (client.patch, "sport:goal-detail", [goal.pk], {}),
        (client.delete, "sport:goal-detail", [goal.pk], {}),
        (client.post, "sport:event-incidents", [match.event.pk], player),
        (client.post, "sport:match-attendance-mark", [match.pk], player),
        (client.post, "sport:match-attendance-bulk", [match.pk], {"action": "arrive", "items": [player]}),
        (client.post, "sport:event-performance-results-bulk", [session.event.pk], {}),
        (client.patch, "sport:performance-result-detail", [result.pk], {}),
        (client.post, "sport:performance-result-void", [result.pk], {"reason": "x"}),
    ]
    for method, name, args, body in writes:
        response = method(reverse(name, args=args), body, format="json")
        assert response.status_code == status.HTTP_403_FORBIDDEN, (name, response.status_code)
    sheet.refresh_from_db()
    assert sheet.score_home == 1 and MatchGoal.all_objects.filter(pk=goal.pk).exists()


def test_club_member_is_never_offered_unlock(ctx):
    event = _past(ctx, SessionFactory).event
    data = client_for(ctx.president.user).get(reverse("sport:session-detail", args=[event.pk])).data
    assert data["can_unlock"] is False


def test_support_view_cannot_read_another_club(ctx, other_ctx):
    event = _past(other_ctx, SessionFactory).event
    response = _support_client(ctx.club).get(reverse("sport:session-detail", args=[event.pk]))
    assert response.status_code == status.HTTP_404_NOT_FOUND


def test_support_session_lists_events_of_its_club_only(ctx, other_ctx):
    mine = _past(ctx, SessionFactory).event
    _past(other_ctx, SessionFactory)
    response = _support_client(ctx.club).get(reverse("sport:session-list"))
    assert response.status_code == status.HTTP_200_OK
    assert [item["id"] for item in response.data["results"]] == [mine.pk]
