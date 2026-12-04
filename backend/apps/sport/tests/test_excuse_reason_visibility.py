"""Qui lit le motif d'une absence excusée (position provisoire la plus
prudente, CLAUDE.md §1 et règle n° 11, à faire trancher par le client) :
le joueur concerné et le Médecin du club lisent tout ; les autres ne
reçoivent que « Voyage » ou « Autre », sans précision."""

import pytest
from django.urls import reverse
from rest_framework import status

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
    ("code", "detail", "expected"),
    [("injured", SECRET, ""), ("travel", SECRET, "Voyage"), ("other", SECRET, "Autre"), ("travel", "", "Voyage")],
)
def test_other_roles_only_read_the_open_labels(ctx, factory, name, code, detail, expected):
    obj = _excused(ctx, factory, ctx.player, code, detail)
    client = client_for(_viewer(ctx, name).user)
    served = []
    for url in _read_urls(factory, obj):
        response = client.get(url)
        assert response.status_code == status.HTTP_200_OK, response.data
        body = response.content.decode()
        assert SECRET not in body and "Blessé" not in body, url
        reasons = _reasons(response.data, ctx.player.pk)
        assert all(reason == expected for reason in reasons), (url, reasons)
        served += reasons
    assert served  # le motif filtré a bien été contrôlé quelque part
    detail_row = client.get(_read_urls(factory, obj)[0]).data["attendances"][0]
    assert (detail_row["status"], detail_row["excused_reason"]) == ("excused_absent", expected)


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
