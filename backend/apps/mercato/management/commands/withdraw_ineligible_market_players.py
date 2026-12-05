"""Reprise des données existantes : retrait du marché des joueurs mineurs ou
sans date de naissance (décision du client du 04/12/2026 ; CDC 4.14, 10.3
n° 65). Décoche « Sur le marché » et annule les offres encore ouvertes ;
aucun transfert effectué n'est touché, aucune notification n'est envoyée.

Simulation par défaut (rien n'est écrit) ; idempotente ::

    python manage.py withdraw_ineligible_market_players
    python manage.py withdraw_ineligible_market_players --apply
"""

from __future__ import annotations

from django.core.management.base import BaseCommand
from django.utils import timezone

from apps.mercato.services import withdraw_all_ineligible_players


class Command(BaseCommand):
    help = "Retire du marché les joueurs mineurs ou sans date de naissance (simulation sans --apply)."

    def add_arguments(self, parser):
        parser.add_argument("--apply", action="store_true", help="Enregistre les changements.")

    def handle(self, *args, **options):
        apply = options["apply"]
        results = withdraw_all_ineligible_players(apply=apply, now=timezone.now())
        # Identifiants seulement : ni nom, ni âge, ni date de naissance.
        for result in results:
            self.stdout.write(
                f"Compte {result.user_id} : adhésions décochées {list(result.membership_ids)}, "
                f"offres annulées {list(result.offer_ids)}."
            )
        flags = sum(len(result.membership_ids) for result in results)
        offers = sum(len(result.offer_ids) for result in results)
        prefix = "Appliqué" if apply else "Simulation (rien n'est enregistré, relancer avec --apply)"
        self.stdout.write(self.style.SUCCESS(f"{prefix} : {flags} case(s) « Sur le marché », {offers} offre(s)."))
