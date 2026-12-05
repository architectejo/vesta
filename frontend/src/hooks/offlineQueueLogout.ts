/**
 * Sort des saisies non envoyées à la déconnexion VOLONTAIRE (CDC 6.6, 10.3
 * n° 199, décision du client du 04/12/2026) : les déclarations de blessure de
 * l'utilisateur sont effacées de l'appareil, ses pointages et mesures restent,
 * rattachés à son compte. Une session expirée n'appelle jamais ce module.
 *
 * « De l'utilisateur » = son compte, quel que soit le club. Les saisies d'un
 * autre compte ou sans auteur connu ne sont jamais touchées.
 */

import { notifyOfflineQueues, type QueueOwner } from "./offlineQueueOwner";

const PREFIX = "vesta.offline.";
const INJURY_PREFIX = `${PREFIX}injury-report.`;
const ATTENDANCE_KEY = /^vesta\.offline\.(session|match)-attendance\.\d+$/;
const MEASURE_QUEUE = `${PREFIX}performance-measures`;
/** Même clé que `REFUSED_MEASURES_KEY` (`useMeasureOutbox`). */
const REFUSED_MEASURES = "vesta.performance.refused-measures";

/** Remplace le message du serveur, qui peut dire qu'un joueur est inapte. */
export const SCRUBBED_REFUSAL_MESSAGE = "Mesure refusée par le serveur. Réessayez pour revoir la raison.";

export interface UnsentEntries {
  injuries: number;
  attendances: number;
  /** Mesures de performance en attente d'envoi. */
  measures: number;
  /** Mesures refusées par le serveur, gardées sur l'appareil. */
  refusedMeasures: number;
}

interface StoredEntry {
  id?: string;
  owner?: QueueOwner | null;
  payload?: { body?: { items?: unknown[] } };
  message?: string;
}

function readList(key: string): StoredEntry[] {
  try {
    const parsed: unknown = JSON.parse(window.localStorage.getItem(key) ?? "[]");
    return Array.isArray(parsed) ? (parsed as StoredEntry[]) : [];
  } catch {
    return [];
  }
}

function storageKeys(): string[] {
  try {
    return Array.from({ length: window.localStorage.length }, (_, i) => window.localStorage.key(i) ?? "");
  } catch {
    return [];
  }
}

const isFrom = (userId: number) => (entry: StoredEntry) => entry?.owner?.userId === userId;

export function summarizeUnsentEntries(userId: number): UnsentEntries {
  const result: UnsentEntries = { injuries: 0, attendances: 0, measures: 0, refusedMeasures: 0 };
  for (const key of storageKeys()) {
    if (key.startsWith(INJURY_PREFIX)) result.injuries += readList(key).filter(isFrom(userId)).length;
    else if (ATTENDANCE_KEY.test(key)) result.attendances += readList(key).filter(isFrom(userId)).length;
    else if (key === MEASURE_QUEUE) {
      result.measures += readList(key)
        .filter(isFrom(userId))
        .reduce((sum, entry) => sum + (entry.payload?.body?.items?.length ?? 1), 0);
    }
  }
  result.refusedMeasures = readList(REFUSED_MEASURES).filter(isFrom(userId)).length;
  return result;
}

export function hasUnsentEntries(entries: UnsentEntries): boolean {
  return Object.values(entries).some((count) => count > 0);
}

function writeList(key: string, entries: StoredEntry[]): void {
  window.localStorage.setItem(key, JSON.stringify(entries));
}

/**
 * Remet les seules entrées effacées, dans la file telle qu'elle est
 * maintenant : le reste a pu être envoyé ou supprimé par un autre onglet et ne
 * doit pas réapparaître.
 */
function putBack(key: string, erased: StoredEntry[]): void {
  const current = readList(key);
  const present = new Set(current.map((entry) => entry.id));
  writeList(key, [...erased.filter((entry) => !present.has(entry.id)), ...current]);
}

/** Rend leur message aux seules mesures expurgées qui sont encore là. */
function putBackMessages(scrubbed: StoredEntry[]): void {
  const messages = new Map(scrubbed.map((entry) => [entry.id, entry.message]));
  writeList(
    REFUSED_MEASURES,
    readList(REFUSED_MEASURES).map((entry) =>
      messages.has(entry.id) && entry.message === SCRUBBED_REFUSAL_MESSAGE
        ? { ...entry, message: messages.get(entry.id) }
        : entry,
    ),
  );
}

/**
 * Efface les données de santé non envoyées de cet utilisateur, et rien d'autre.
 * Renvoie de quoi les remettre si la déconnexion n'aboutit pas.
 */
export function eraseUnsentHealthData(userId: number): () => void {
  const mine = isFrom(userId);
  const erased = new Map<string, StoredEntry[]>();
  let scrubbed: StoredEntry[] = [];
  try {
    for (const key of storageKeys()) {
      if (!key.startsWith(INJURY_PREFIX)) continue;
      const entries = readList(key);
      const kept = entries.filter((entry) => !mine(entry));
      if (kept.length === entries.length) continue;
      erased.set(key, entries.filter(mine));
      if (kept.length === 0) window.localStorage.removeItem(key);
      else window.localStorage.setItem(key, JSON.stringify(kept));
    }
    const refused = readList(REFUSED_MEASURES);
    if (refused.some(mine)) {
      scrubbed = refused.filter(mine);
      window.localStorage.setItem(
        REFUSED_MEASURES,
        JSON.stringify(refused.map((entry) => (mine(entry) ? { ...entry, message: SCRUBBED_REFUSAL_MESSAGE } : entry))),
      );
    }
  } catch {
    // Stockage indisponible : la déconnexion doit tout de même aboutir.
  }
  notifyOfflineQueues();
  return () => {
    try {
      erased.forEach((entries, key) => putBack(key, entries));
      if (scrubbed.length > 0) putBackMessages(scrubbed);
    } catch {
      // Stockage indisponible : rien à remettre.
    }
    notifyOfflineQueues();
  };
}
