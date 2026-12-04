import { todayIsoDate } from "./sportTime";

/**
 * Façon de proposer le pointage d'une arrivée selon le jour de l'événement
 * (fuseau du club). L'API n'accepte qu'une heure comprise dans cette journée
 * et pas dans le futur (CDC 10.3 n° 194) : l'interface évite seulement de
 * proposer un geste voué au refus, l'API reste seule juge.
 *
 * - `now` : jour de l'événement, pointage immédiat ;
 * - `enter_time` : événement passé (déverrouillé), heure à saisir ;
 * - `unavailable` : à venir, ou passé sans le droit de saisir une heure.
 */
export type ArrivalMode = "now" | "enter_time" | "unavailable";

export function arrivalMode(
  eventDate: string,
  timeZone: string | undefined,
  canSetTime: boolean,
  now: Date = new Date(),
): ArrivalMode {
  const today = todayIsoDate(timeZone, now);
  if (eventDate === today) return "now";
  return eventDate < today && canSetTime ? "enter_time" : "unavailable";
}

/** Explication affichée à qui peut pointer mais ne le peut pas pour cet événement. */
export function arrivalUnavailableMessage(
  kind: "session" | "match",
  eventDate: string,
  timeZone: string | undefined,
): string {
  if (eventDate > todayIsoDate(timeZone)) {
    return "Les arrivées se pointent le jour même.";
  }
  const event = kind === "session" ? "de la séance" : "du match";
  return `La journée ${event} est passée : seul le Coach ou son assistant peut saisir une heure d'arrivée.`;
}
