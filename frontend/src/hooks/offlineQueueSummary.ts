/**
 * Inventaire des files locales (CDC 6.6) pour signaler, sur n'importe quelle
 * page, les saisies qui attendent leur envoi. Lecture seule : chaque file est
 * envoyée par la page qui l'a créée.
 */

import { getCurrentOwner, isSameOwner, type QueueOwner } from "./offlineQueueOwner";

const PREFIX = "vesta.offline.";

export interface PendingGroup {
  href: string;
  label: string;
  count: number;
  /** Plus ancienne saisie du groupe. */
  since: string;
}

export interface OfflineSummary {
  /** Saisies de l'utilisateur connecté. */
  own: PendingGroup[];
  /** Nombre de saisies sans auteur connu : jamais envoyées, et rien n'en est
   * montré (ni événement, ni lien) puisqu'on ignore à qui elles sont. */
  unknownCount: number;
}

interface StoredItem {
  createdAt?: string;
  owner?: QueueOwner | null;
  payload?: { eventId?: number };
}

function describe(key: string, item: StoredItem): { href: string; label: string } | null {
  const name = key.slice(PREFIX.length);
  if (name === "performance-measures") {
    const eventId = item.payload?.eventId;
    return eventId ? { href: `/seances/${eventId}`, label: "Mesures d'une séance (onglet Bilan)" } : null;
  }
  const found = /^(session-attendance|match-attendance|injury-report\.session|injury-report\.match)\.(\d+)$/.exec(name);
  if (!found) return null;
  const [, kind = "", id = ""] = found;
  const isMatch = kind === "match-attendance" || kind === "injury-report.match";
  const what = kind.startsWith("injury") ? "Blessures déclarées" : "Pointages";
  return { href: `${isMatch ? "/matchs" : "/seances"}/${id}`, label: `${what} ${isMatch ? "d'un match" : "d'une séance"}` };
}

function add(groups: Map<string, PendingGroup>, key: string, item: StoredItem): void {
  const target = describe(key, item);
  if (!target) return;
  const id = `${target.href}|${target.label}`;
  const since = item.createdAt ?? "";
  const group = groups.get(id);
  if (!group) {
    groups.set(id, { ...target, count: 1, since });
    return;
  }
  group.count += 1;
  if (since < group.since) group.since = since;
}

export function summarizeOfflineQueues(): OfflineSummary {
  const own = new Map<string, PendingGroup>();
  let unknownCount = 0;
  const owner = getCurrentOwner();
  if (owner) {
    try {
      for (let i = 0; i < window.localStorage.length; i += 1) {
        const key = window.localStorage.key(i);
        if (!key?.startsWith(PREFIX)) continue;
        let items: unknown;
        try {
          items = JSON.parse(window.localStorage.getItem(key) ?? "[]");
        } catch {
          continue;
        }
        if (!Array.isArray(items)) continue;
        for (const item of items as StoredItem[]) {
          if (!item.owner) unknownCount += 1;
          else if (isSameOwner(item.owner, owner)) add(own, key, item);
        }
      }
    } catch {
      // Stockage indisponible : rien à signaler.
    }
  }
  return { own: [...own.values()], unknownCount };
}
