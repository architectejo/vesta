"""Tests de la commande ``seed_simulation`` sur la base de TEST, avec un
club entierement fictif (aucune donnee reelle, aucun fichier de ``data/``).

Defauts couverts (remontes par dev-b, base neuve + club fictif) :
a) le plan tactique ne place que des joueurs eligibles (jamais un joueur
   que les cartons du seed viennent de suspendre) ;
b) aucune seance/match passe n'est laisse deverrouille (CDC 4.7) ;
c) comptes de simulation : ``must_change_password`` leve et derniere
   version des CGU acceptee (journalisee au nom du compte Systeme) ;
   option refusee en bloc sur un club ayant le moindre compte reel
   (audit M1 : ``.invalid`` n'est PAS un domaine de simulation) ;
d) mercato : aucun slug fige, un autre club 100 % simulation est utilise,
   jamais un club reel (audit m2) ;
e) logo facultatif : ``data/logo.jpeg`` absent -> pas d'echec.
"""

from __future__ import annotations

import datetime
from collections import Counter
from io import StringIO

import pytest
from django.core.management import call_command
from django.core.management.base import CommandError
from django.utils import timezone

from apps.accounts.models import TermsAcceptance, User
from apps.accounts.tests.factories import SuperuserFactory, TermsVersionFactory, UserFactory
from apps.assemblies.models import Assembly
from apps.audit.models import AuditLog
from apps.clubs.models import Membership, MembershipRole, Season
from apps.clubs.tests.factories import ClubFactory, ClubSettingsFactory, MembershipFactory, MembershipRoleFactory
from apps.core.management.commands.seed_simulation import is_simulation_email
from apps.core.reserved_accounts import SYSTEM_ACTOR_EMAIL
from apps.mercato.models import TransferOffer
from apps.sport import services as sport_services
from apps.social.models import Announcement, Post
from apps.sport.models import Attendance, Evaluation, Event, Session, Suspension, TacticalPlan, TacticalPlanPlacement
from apps.treasury.models import Due, Expense

pytestmark = pytest.mark.django_db


def _fictive_user(email: str, **kwargs) -> User:
    return UserFactory(email=email, must_change_password=True, **kwargs)


@pytest.fixture
def fictive_setup(settings, tmp_path):
    settings.DEBUG = True
    # Logo absent : BASE_DIR pointe vers un dossier sans ``data/logo.jpeg``.
    fake_backend = tmp_path / "backend"
    fake_backend.mkdir()
    settings.BASE_DIR = fake_backend

    # Superuser de plateforme (PAS le compte technique « Systeme », que la
    # commande cree elle-meme via ``get_system_actor``).
    system = SuperuserFactory(email="superadmin@plateforme.test")
    terms = TermsVersionFactory(created_by=system)

    club = ClubFactory(name="Club Fictif", slug="club-fictif")
    ClubSettingsFactory(club=club)

    def _member(email, *roles):
        membership = MembershipFactory(club=club, user=_fictive_user(email), added_by=system)
        for role in roles:
            MembershipRoleFactory(membership=membership, club=club, role=role, appointed_by=system)
        return membership

    _member("fondateur@demo.local", MembershipRole.Role.PRESIDENT)
    _member("tresorier@demo.local", MembershipRole.Role.TREASURER)
    _member("coach@demo.local", MembershipRole.Role.COACH)
    players = [_member(f"joueur{i:02d}@demo.local") for i in range(24)]

    # Second club fictif (slug quelconque, PAS ``club-test-1``) pour le mercato.
    other = ClubFactory(name="Autre Club Fictif", slug="autre-club-fictif")
    ClubSettingsFactory(club=other)
    other_president = MembershipFactory(club=other, user=_fictive_user("president@autre.test"), added_by=system)
    MembershipRoleFactory(membership=other_president, club=other, role=MembershipRole.Role.PRESIDENT, appointed_by=system)
    other_player = MembershipFactory(club=other, user=_fictive_user("cible@autre.test"), added_by=system)

    return dict(club=club, other_club=other, system=system, terms=terms, players=players, other_player=other_player)


def _add_real_member(club, email: str, added_by) -> User:
    """Compte d'apparence reelle (ou a adresse provisoire ``.invalid``)."""

    user = UserFactory(email=email, must_change_password=True)
    MembershipFactory(club=club, user=user, added_by=added_by)
    return user


def _run_seed(slug: str, *extra):
    out, err = StringIO(), StringIO()
    call_command("seed_simulation", "--club", slug, *extra, stdout=out, stderr=err)
    return out.getvalue(), err.getvalue()


def test_is_simulation_email():
    assert is_simulation_email("a@demo.local")
    assert is_simulation_email("a@club.test")
    assert is_simulation_email("tresorier.adjoint@example.org")
    # ``.invalid`` = adresses provisoires de comptes REELS (audit M1).
    assert not is_simulation_email("a@club.invalid")
    assert not is_simulation_email(SYSTEM_ACTOR_EMAIL)
    assert not is_simulation_email("joueur@gmail.com")
    assert not is_simulation_email("")


def test_seed_simulation_on_fictive_club(fictive_setup):
    club = fictive_setup["club"]
    out, err = _run_seed(club.slug, "--prepare-e2e-accounts")

    # Aucune section ne doit echouer (en particulier Sport, defaut a).
    assert "ECHEC" not in err, err
    assert "seed_simulation terminé." in out

    # (e) logo absent : signale, sans echec.
    assert "Logo absent" in out

    # (a) plan tactique publie, uniquement avec des joueurs eligibles.
    plan = TacticalPlan.all_objects.get(club=club, name="Simulation — plan de démonstration")
    assert plan.is_published
    placements = list(TacticalPlanPlacement.all_objects.filter(club=club, plan=plan).select_related("membership"))
    assert len(placements) == 11
    from apps.sport.models import Suspension

    suspended_ids = set(Suspension.all_objects.filter(club=club).values_list("membership_id", flat=True))
    assert suspended_ids, "le seed doit declencher au moins une suspension"
    assert not suspended_ids & {p.membership_id for p in placements}

    # (b) aucune seance/match passe n'est laisse deverrouille.
    today = sport_services.get_club_today(club)
    past_events = list(Event.all_objects.filter(club=club, event_date__lt=today))
    assert len(past_events) >= 6
    for event in past_events:
        assert event.unlocked_by_id is None
        assert sport_services.is_event_locked(event)
    assert AuditLog.objects.filter(action_type="sport.event_relocked").count() >= 6

    # (c) comptes de simulation prets pour l'e2e (club 100 % simulation).
    terms = fictive_setup["terms"]
    for email in ("fondateur@demo.local", "coach@demo.local", "joueur00@demo.local", "tresorier.adjoint@example.org"):
        user = User.objects.get(email=email)
        assert user.must_change_password is False, email
        assert TermsAcceptance.objects.filter(user=user, terms_version=terms).exists(), email
    assert AuditLog.objects.filter(action_type="accounts.terms.accepted").exists()

    # (m1) auteur au journal = compte « Systeme » (la commande), jamais le joueur.
    waived = AuditLog.objects.filter(action_type="accounts.simulation_password_change_waived")
    assert waived.exists()
    for entry in waived:
        assert entry.actor.email == SYSTEM_ACTOR_EMAIL
        assert entry.after["context"] == "seed_simulation"
    simulated_terms = AuditLog.objects.filter(action_type="accounts.simulation_terms_accepted")
    assert simulated_terms.exists()
    for entry in simulated_terms:
        assert entry.actor.email == SYSTEM_ACTOR_EMAIL
        assert entry.after["simulated"] is True
        assert entry.after["context"] == "seed_simulation"
    fondateur = User.objects.get(email="fondateur@demo.local")
    # Filtrage en Python (pas de lookup JSON : comportement SQLite/MySQL distinct, CLAUDE.md §9).
    assert any(e.after.get("target_user_id") == fondateur.pk for e in simulated_terms)

    # (d) mercato : l'autre club (100 % simulation) est utilise.
    assert TransferOffer.objects.filter(target_club=club, target_membership=fictive_setup["other_player"]).exists()


def test_prepare_e2e_refused_on_mixed_club_without_any_change(fictive_setup):
    """Audit M1 : tout ou rien. Un club ayant ne serait-ce qu'un compte reel
    (ici une adresse provisoire ``.invalid`` et une adresse ordinaire) est
    refuse AVANT toute ecriture : aucun compte modifie, aucune donnee de
    simulation creee."""

    club = fictive_setup["club"]
    provisional = _add_real_member(club, "x@club.invalid", fictive_setup["system"])
    real = _add_real_member(club, "vrai.joueur@gmail.com", fictive_setup["system"])
    audit_count = AuditLog.objects.count()

    with pytest.raises(CommandError, match="--prepare-e2e-accounts refusée"):
        _run_seed(club.slug, "--prepare-e2e-accounts")

    for user in (provisional, real, User.objects.get(email="fondateur@demo.local")):
        user.refresh_from_db()
        assert user.must_change_password is True, user.email
        assert not TermsAcceptance.objects.filter(user=user).exists(), user.email
    assert AuditLog.objects.count() == audit_count
    assert not Session.all_objects.filter(club=club).exists()
    assert not User.objects.filter(email="tresorier.adjoint@example.org").exists()


def test_provisional_invalid_account_never_treated_as_simulation(fictive_setup):
    """Audit M1 : un compte ``x@club.invalid`` (adresse provisoire d'un vrai
    joueur) seul dans un club suffit a refuser l'option, et reste inchange."""

    club = fictive_setup["club"]
    provisional = _add_real_member(club, "x@club.invalid", fictive_setup["system"])
    with pytest.raises(CommandError, match="1 compte"):
        _run_seed(club.slug, "--prepare-e2e-accounts")
    provisional.refresh_from_db()
    assert provisional.must_change_password is True
    assert not TermsAcceptance.objects.filter(user=provisional).exists()
    assert not AuditLog.objects.filter(action_type__startswith="accounts.simulation_").exists()


def test_mercato_never_uses_a_real_club(fictive_setup):
    """Audit m2 : un autre club ayant un compte reel n'est jamais pris comme
    partenaire du mercato (aucun joueur mis sur le marche, aucune offre) ;
    la section est sautee proprement."""

    other = fictive_setup["other_club"]
    _add_real_member(other, "vrai.joueur@gmail.com", fictive_setup["system"])
    out, err = _run_seed(fictive_setup["club"].slug)
    assert "section mercato ignorée (1 club(s) réel(s) écarté(s)" in out
    assert "ECHEC" not in err, err
    assert not TransferOffer.objects.exists()
    target = Membership.all_objects.get(pk=fictive_setup["other_player"].pk)
    assert target.is_on_transfer_market is False


def test_seed_simulation_is_rerunnable_and_keeps_events_locked(fictive_setup):
    club = fictive_setup["club"]
    _run_seed(club.slug)
    out, err = _run_seed(club.slug)
    assert "seed_simulation terminé." in out
    today = sport_services.get_club_today(club)
    assert not Event.all_objects.filter(club=club, event_date__lt=today, unlocked_by__isnull=False).exists()


def test_mercato_skipped_cleanly_without_other_club(settings, fictive_setup):
    from apps.clubs.models import Club

    other = Club.objects.get(slug="autre-club-fictif")
    from apps.clubs.models import Membership

    Membership.all_objects.filter(club=other).update(status=Membership.Status.DEPARTED)
    out, err = _run_seed(fictive_setup["club"].slug)
    assert "section mercato ignorée" in out
    assert "ECHEC" not in err, err


def test_without_option_no_account_is_modified(fictive_setup):
    """Par defaut (sans --prepare-e2e-accounts), aucun mot de passe initial
    n'est leve et aucune CGU n'est acceptee, meme pour les domaines fictifs
    (le club pilote reel a des comptes a adresse provisoire .invalid)."""

    out, err = _run_seed(fictive_setup["club"].slug)
    assert "option --prepare-e2e-accounts non fournie" in out
    for email in ("fondateur@demo.local", "coach@demo.local", "joueur00@demo.local"):
        user = User.objects.get(email=email)
        assert user.must_change_password is True, email
        assert not TermsAcceptance.objects.filter(user=user).exists(), email
    assert not AuditLog.objects.filter(action_type="accounts.simulation_password_change_waived").exists()


def _simulate_today(monkeypatch, day: datetime.date, hour: int = 12) -> None:
    """Decale ``timezone.now`` au ``day`` voulu (l'horloge continue d'avancer)."""

    real_now = timezone.now
    target = datetime.datetime.combine(day, datetime.time(hour, 0), tzinfo=datetime.timezone.utc)
    delta = target - real_now()
    monkeypatch.setattr(timezone, "now", lambda: real_now() + delta)


def _joined_long_ago(club) -> None:
    """Arrivees anterieures aux dates simulees, quel que soit le jour reel
    d'execution (aucun du avant le mois d'arrivee)."""

    Membership.all_objects.filter(club=club).update(joined_on=datetime.date(2026, 1, 1))


@pytest.mark.parametrize(
    ("today", "history_month"),
    [
        # 1er janvier : l'historique tombe sur l'annee precedente.
        (datetime.date(2027, 1, 1), datetime.date(2026, 12, 1)),
        # Mois de reference = fevrier (28 jours), meme annee que le jour.
        (datetime.date(2027, 3, 10), datetime.date(2027, 2, 1)),
    ],
)
def test_seed_simulation_does_not_depend_on_the_current_year(fictive_setup, monkeypatch, today, history_month):
    _simulate_today(monkeypatch, today)
    club = fictive_setup["club"]
    _joined_long_ago(club)

    out, err = _run_seed(club.slug)

    assert "ECHEC" not in err, err
    assert "non effectuée" not in out, out
    assert "INATTENDU" not in out, out
    current = Season.all_objects.get(club=club, is_current=True)
    assert current.label == str(today.year)
    eval_session = Session.all_objects.get(club=club, event__event_date=today)
    assert eval_session.event.season_id == current.pk
    assert Evaluation.all_objects.filter(club=club, event=eval_session.event).count() == 3

    history = list(Event.all_objects.filter(club=club, event_date__lt=today).select_related("season"))
    assert len(history) == 6
    for event in history:
        assert event.event_date.replace(day=1) == history_month
        assert event.season.label == str(history_month.year)
        assert event.unlocked_by_id is None
    assert sorted(e.event_date.weekday() for e in history) == [2, 2, 2, 6, 6, 6]
    assert Suspension.all_objects.filter(club=club).exists()
    assert Assembly.all_objects.get(club=club).scheduled_date.replace(day=1) == history_month
    for expense in Expense.all_objects.filter(club=club):
        assert expense.expense_date.replace(day=1) == history_month
    assert Due.all_objects.filter(club=club).count() == 2


def test_rerun_in_a_later_year_keeps_the_history_month_without_duplicates(fictive_setup, monkeypatch):
    club = fictive_setup["club"]
    _joined_long_ago(club)
    _simulate_today(monkeypatch, datetime.date(2026, 12, 15))
    _run_seed(club.slug)
    counted = (Expense, Assembly, Announcement, Due, Post)
    before = [model.all_objects.filter(club=club).count() for model in counted]
    sessions_before = Session.all_objects.filter(club=club).count()

    monkeypatch.undo()
    _simulate_today(monkeypatch, datetime.date(2027, 1, 20))
    out, err = _run_seed(club.slug)

    assert "ECHEC" not in err, err
    assert "Mois de référence de l'historique : novembre 2026." in out
    assert [model.all_objects.filter(club=club).count() for model in counted] == before
    # Seule la seance d'evaluation du nouveau jour s'ajoute, dans la saison 2027.
    assert Session.all_objects.filter(club=club).count() == sessions_before + 1
    assert [s.label for s in Season.all_objects.filter(club=club, is_current=True)] == ["2027"]


@pytest.mark.parametrize(
    # Heure UTC ; club a Africa/Kinshasa (UTC+1) : avant la seance, puis apres.
    ("hour", "today_late"),
    [(8, 0), (19, 1)],
)
def test_seed_attendance_is_a_realistic_mix(fictive_setup, monkeypatch, hour, today_late):
    today = datetime.date(2027, 3, 10)
    _simulate_today(monkeypatch, today, hour)
    club = fictive_setup["club"]
    _joined_long_ago(club)

    out, err = _run_seed(club.slug)

    assert "ECHEC" not in err, err
    assert "ATTENTION" not in out, out
    sessions = list(Session.all_objects.filter(club=club).select_related("event"))
    assert len(sessions) == 4
    for session in sessions:
        rows = list(Attendance.all_objects.filter(club=club, event=session.event))
        by_status = Counter(row.status for row in rows)
        assert all(row.arrived_at <= timezone.now() for row in rows if row.arrived_at)
        assert by_status[Attendance.Status.EXCUSED_ABSENT] >= 1
        if session.event.event_date == today:
            assert by_status[Attendance.Status.PRESENT] == 10
            assert by_status[Attendance.Status.LATE_ABSENT] == today_late
        else:
            assert len(rows) == 14  # 16 joueurs, dont 2 absents sans pointage
            assert by_status[Attendance.Status.PRESENT] == 10
            assert by_status[Attendance.Status.LATE_ABSENT] == 2
            assert by_status[Attendance.Status.EXCUSED_ABSENT] == 2


def test_seed_warns_when_the_debtor_joined_after_the_history_month(fictive_setup, monkeypatch):
    club = fictive_setup["club"]
    _simulate_today(monkeypatch, datetime.date(2027, 3, 10))
    Membership.all_objects.filter(club=club).update(joined_on=datetime.date(2027, 3, 1))

    out, err = _run_seed(club.slug)

    assert "ECHEC" not in err, err
    assert "après le mois de référence" in out
    assert not Due.all_objects.filter(club=club).exists()


def _season(club, author, label: str, start: datetime.date, end: datetime.date, *, is_current: bool = False) -> Season:
    return Season.all_objects.create(
        club=club, label=label, start_date=start, end_date=end, is_current=is_current, created_by=author
    )


def _season_state(club) -> list[tuple]:
    return list(
        Season.all_objects.filter(club=club)
        .order_by("pk")
        .values_list("pk", "label", "start_date", "end_date", "is_current")
    )


def _assert_refused_without_any_write(club, match: str) -> None:
    models = (AuditLog, User, Membership, MembershipRole, Season, Session, Due, Expense)

    def _counts():
        return [getattr(m, "all_objects", m.objects).count() for m in models]

    counts, seasons = _counts(), _season_state(club)
    with pytest.raises(CommandError, match=match):
        _run_seed(club.slug)
    assert _counts() == counts
    assert _season_state(club) == seasons


# (label, debut, fin, courante) ; le jour simule est le 10/03/2027.
_Y2026 = (datetime.date(2026, 1, 1), datetime.date(2026, 12, 31))
_Y2027 = (datetime.date(2027, 1, 1), datetime.date(2027, 12, 31))


@pytest.mark.parametrize(
    "seasons",
    [
        [],
        [("2026", *_Y2026, True)],
        [("2027", *_Y2027, False)],
        [("2026", *_Y2026, True), ("2027", *_Y2027, False)],
        [("2026", *_Y2026, True), ("2027", *_Y2027, True)],
    ],
    ids=["aucune-saison", "courante-passee", "couvrante-non-courante", "autre-courante", "deux-courantes"],
)
def test_real_club_current_season_never_changed(fictive_setup, monkeypatch, seasons):
    _simulate_today(monkeypatch, datetime.date(2027, 3, 10))
    club, system = fictive_setup["club"], fictive_setup["system"]
    _add_real_member(club, "vrai.joueur@gmail.com", system)
    for label, start, end, is_current in seasons:
        _season(club, system, label, start, end, is_current=is_current)

    _assert_refused_without_any_write(club, "a des comptes réels")


def test_real_club_with_current_season_covering_today_keeps_it(fictive_setup, monkeypatch):
    _simulate_today(monkeypatch, datetime.date(2027, 3, 10))
    club, system = fictive_setup["club"], fictive_setup["system"]
    _joined_long_ago(club)
    _add_real_member(club, "x@club.invalid", system)
    _season(club, system, "2027", *_Y2027, is_current=True)
    before = _season_state(club)

    out, err = _run_seed(club.slug)

    assert "seed_simulation terminé." in out, err
    assert _season_state(club) == before
    assert not AuditLog.objects.filter(action_type__in=["sport.season_closed", "sport.season_made_current"]).exists()


def test_simulation_club_old_current_season_is_replaced(fictive_setup, monkeypatch):
    _simulate_today(monkeypatch, datetime.date(2027, 3, 10))
    club, system = fictive_setup["club"], fictive_setup["system"]
    _joined_long_ago(club)
    old = _season(club, system, "2026", *_Y2026, is_current=True)

    out, err = _run_seed(club.slug)

    assert "ECHEC" not in err, err
    old.refresh_from_db()
    assert old.is_current is False
    assert Season.all_objects.get(club=club, is_current=True).label == "2027"


@pytest.mark.parametrize(
    ("label", "start", "end"),
    [
        # Saison homonyme qui ne couvre pas le jour.
        ("2027", datetime.date(2027, 7, 1), datetime.date(2028, 6, 30)),
        # Autre libelle, mais chevauchement avec l'annee civile a creer.
        ("2026-2027", datetime.date(2026, 7, 1), datetime.date(2027, 1, 31)),
    ],
)
def test_overlapping_season_is_refused_without_any_write(fictive_setup, monkeypatch, label, start, end):
    _simulate_today(monkeypatch, datetime.date(2027, 3, 10))
    club = fictive_setup["club"]
    _season(club, fictive_setup["system"], label, start, end)

    _assert_refused_without_any_write(club, "elle chevaucherait")


def test_homonym_seasons_not_covering_today_are_never_reused(fictive_setup, monkeypatch):
    """Deux saisons de meme libelle, hors de l'annee a creer : ni
    ``MultipleObjectsReturned``, ni reprise comme saison courante."""

    _simulate_today(monkeypatch, datetime.date(2027, 3, 10))
    club, system = fictive_setup["club"], fictive_setup["system"]
    _joined_long_ago(club)
    homonyms = [
        _season(club, system, "2027", datetime.date(year, 1, 1), datetime.date(year, 12, 31))
        for year in (2020, 2021)
    ]

    out, err = _run_seed(club.slug)

    assert "ECHEC" not in err, err
    current = Season.all_objects.get(club=club, is_current=True)
    assert current.pk not in {s.pk for s in homonyms}
    assert (current.start_date, current.end_date) == _Y2027
    assert Season.all_objects.filter(club=club).count() == 3
