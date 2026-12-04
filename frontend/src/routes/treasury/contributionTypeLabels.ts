import type { ContributionNature, ContributionPeriodicity, ContributionType } from "../../api/treasury";
import { formatAmount, formatNumber } from "./money";

export const NATURE_LABELS: Record<ContributionNature, string> = {
  mandatory: "Obligatoire",
  free: "Libre",
};

export const PERIODICITY_LABELS: Record<ContributionPeriodicity, string> = {
  monthly: "Mensuelle",
  annual: "Annuelle",
  one_off: "Ponctuelle",
};

export const PERIODICITY_OPTIONS: ReadonlyArray<readonly [ContributionPeriodicity, string]> = [
  ["monthly", PERIODICITY_LABELS.monthly],
  ["annual", PERIODICITY_LABELS.annual],
  ["one_off", PERIODICITY_LABELS.one_off],
];

/** Ligne de résumé d'un type : « Obligatoire · Mensuelle · 20 USD ». La
 * devise vient de l'API ; tant qu'elle n'est pas connue, seul le nombre est affiché. */
export function describeContributionType(type: ContributionType, currency: string): string {
  const parts = [NATURE_LABELS[type.nature], PERIODICITY_LABELS[type.periodicity]];
  if (type.amount) parts.push(currency ? formatAmount(type.amount, currency) : formatNumber(type.amount));
  return parts.join(" · ");
}
