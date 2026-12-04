"""Avertissement « caisse négative » avant la libération d'une dépense
(décision du client du 04/12/2026 ; CDC 4.5 : caisse disponible =
encaissements - dépenses libérées).

Règles testées :
- le calcul (caisse disponible, caisse après libération) vient du service,
  en ``Decimal`` arrondi à 2 décimales ;
- l'avertissement apparaît quand la caisse deviendrait négative, jamais
  sinon ;
- il n'empêche ni la libération normale ni la libération par dérogation,
  qui restent journalisées comme avant ;
- il n'est visible que des rôles qui libèrent (Président, Vice-président) ;
- étanchéité entre clubs (dépense d'un autre club : 404 ; caisse propre à
  chaque club).
"""

from __future__ import annotations

from decimal import Decimal

import pytest
from rest_framework.test import APIClient

from apps.audit.models import AuditLog
from apps.treasury import services
from apps.treasury.models import Expense
from apps.treasury.tests.conftest import assert_logged_by
from apps.treasury.tests.expense_helpers import (
    days_ago,
    make_category,
    make_expense,
    mandatory_type,
    pay_mandatory,
    release,
)
from apps.treasury.tests.test_views_expenses import client_for, url

pytestmark = pytest.mark.django_db


def fund(ctx, amount: str) -> None:
    """Encaissement validé et scellé : la caisse disponible augmente."""

    pay_mandatory(ctx, ctx.player, mandatory_type(ctx, amount), amount=amount)


def preview(ctx, expense, by=None):
    return services.get_expense_release_preview(expense=expense, requested_by=(by or ctx.president).user)


class TestService:
    def test_no_warning_when_cash_stays_positive_or_zero(self, ctx):
        fund(ctx, "40")
        result = preview(ctx, make_expense(ctx, amount="40"))
        assert result.available_cash == Decimal("40.00")
        assert result.cash_after_release == Decimal("0.00")
        assert result.would_be_negative is False
        assert result.warning is None

    def test_warning_when_cash_would_become_negative(self, ctx):
        fund(ctx, "20")
        result = preview(ctx, make_expense(ctx, amount="30"))
        assert isinstance(result.cash_after_release, Decimal)
        assert result.available_cash == Decimal("20.00")
        assert result.cash_after_release == Decimal("-10.00")
        assert result.would_be_negative is True
        assert result.warning == (
            "Attention : la caisse disponible est de 20 USD. Après cette libération, elle sera de -10 USD. "
            "Vous pouvez tout de même libérer la dépense."
        )

    def test_cents_are_kept_and_formatted(self, ctx):
        fund(ctx, "5")
        result = preview(ctx, make_expense(ctx, amount="7.5"))
        assert result.cash_after_release == Decimal("-2.50")
        assert "elle sera de -2,50 USD" in result.warning

    def test_already_released_expenses_are_deducted(self, ctx):
        fund(ctx, "50")
        release(ctx, make_expense(ctx, amount="45"))
        result = preview(ctx, make_expense(ctx, make_category(ctx, name="Eau"), amount="10"))
        assert result.available_cash == Decimal("5.00") == services.get_available_cash(ctx.club)
        assert result.cash_after_release == Decimal("-5.00")

    def test_preview_writes_nothing(self, ctx):
        expense = make_expense(ctx, amount="30")
        logs = AuditLog.objects.count()
        preview(ctx, expense)
        assert Expense.all_objects.get(pk=expense.pk).status == Expense.Status.PENDING
        assert AuditLog.objects.count() == logs

    @pytest.mark.parametrize("role", ["treasurer", "assistant_treasurer", "player"])
    def test_reserved_to_releasers(self, ctx, role):
        with pytest.raises(services.TreasuryPermissionError):
            preview(ctx, make_expense(ctx), by=getattr(ctx, role))

    def test_only_pending_expenses(self, ctx):
        expense = release(ctx, make_expense(ctx))
        with pytest.raises(services.TreasuryValidationError):
            preview(ctx, expense)


class TestReleaseIsNeverBlocked:
    def test_normal_release_goes_through_and_is_logged(self, ctx):
        fund(ctx, "10")
        expense = make_expense(ctx, amount="30")
        assert preview(ctx, expense, by=ctx.vice_president).would_be_negative is True
        released = release(ctx, expense)
        assert released.status == Expense.Status.RELEASED
        assert services.get_available_cash(ctx.club) == Decimal("-20.00")
        assert_logged_by("treasury.expense.released", ctx.vice_president.user, club=ctx.club, obj=released)

    def test_derogation_release_goes_through_and_is_logged(self, ctx):
        release(ctx, make_expense(ctx, amount="5"), now=days_ago(10))  # bloquante, caisse déjà à -5
        urgent = make_expense(ctx, make_category(ctx, name="Urgence"), amount="20")
        result = preview(ctx, urgent)
        assert result.available_cash == Decimal("-5.00")
        assert result.cash_after_release == Decimal("-25.00")
        assert result.would_be_negative is True
        released = services.release_expense_with_derogation(
            expense=urgent, president=ctx.president.user, reason="Blessé à soigner"
        )
        assert released.status == Expense.Status.RELEASED
        assert services.get_available_cash(ctx.club) == Decimal("-25.00")
        assert_logged_by("treasury.expense.derogation_granted", ctx.president.user, club=ctx.club)
        assert_logged_by("treasury.expense.released", ctx.president.user, club=ctx.club, obj=released)


class TestApi:
    @pytest.mark.parametrize("role", ["president", "vice_president"])
    def test_releasers_get_the_api_computation(self, ctx, role):
        fund(ctx, "20")
        expense = make_expense(ctx, amount="30")
        response = client_for(getattr(ctx, role)).get(url("expense-release-preview", expense.pk))
        assert response.status_code == 200, response.data
        assert response.data == {
            "expense_id": expense.pk,
            "amount": "30.00",
            "currency": "USD",
            "available_cash": "20.00",
            "cash_after_release": "-10.00",
            "would_be_negative": True,
            "warning": (
                "Attention : la caisse disponible est de 20 USD. Après cette libération, elle sera de -10 USD. "
                "Vous pouvez tout de même libérer la dépense."
            ),
        }

    def test_no_warning_payload(self, ctx):
        fund(ctx, "50")
        expense = make_expense(ctx, amount="30")
        data = client_for(ctx.president).get(url("expense-release-preview", expense.pk)).data
        assert data["would_be_negative"] is False and data["warning"] is None
        assert data["cash_after_release"] == "20.00"

    @pytest.mark.parametrize("role", ["treasurer", "assistant_treasurer", "player"])
    def test_other_roles_are_refused(self, ctx, role):
        expense = make_expense(ctx, amount="30")
        response = client_for(getattr(ctx, role)).get(url("expense-release-preview", expense.pk))
        assert response.status_code == 403
        assert "available_cash" not in response.data

    def test_unauthenticated_refused(self, ctx):
        expense = make_expense(ctx)
        assert APIClient().get(url("expense-release-preview", expense.pk)).status_code == 401

    def test_not_pending_is_a_400(self, ctx):
        expense = release(ctx, make_expense(ctx))
        response = client_for(ctx.president).get(url("expense-release-preview", expense.pk))
        assert response.status_code == 400


class TestIsolation:
    def test_foreign_expense_is_a_404(self, ctx, other_ctx):
        foreign = make_expense(other_ctx, amount="30")
        response = client_for(ctx.president).get(url("expense-release-preview", foreign.pk))
        assert response.status_code == 404
        assert "available_cash" not in response.data

    def test_cash_of_another_club_never_counts(self, ctx, other_ctx):
        fund(other_ctx, "1000")
        expense = make_expense(ctx, amount="30")
        data = client_for(ctx.president).get(url("expense-release-preview", expense.pk)).data
        assert data["available_cash"] == "0.00"
        assert data["would_be_negative"] is True

    def test_currency_is_the_club_one(self, other_ctx):
        expense = make_expense(other_ctx, amount="25000")
        data = client_for(other_ctx.president).get(url("expense-release-preview", expense.pk)).data
        assert data["currency"] == "CDF"
        assert "elle sera de -25 000 CDF" in data["warning"]
