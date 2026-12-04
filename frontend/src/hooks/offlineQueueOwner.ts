/**
 * Auteur des actions saisies hors connexion (CDC 6.6). Seuls les identifiants
 * de l'utilisateur et du club sont enregistrés avec l'action.
 */

import { getAccessToken, getStoredIdentity } from "../auth/session";

export interface QueueOwner {
  userId: number;
  clubId: number | null;
}

/** Identité de la session ouverte dans cet onglet, sinon `null`. */
export function getCurrentOwner(): QueueOwner | null {
  if (!getAccessToken()) return null;
  const identity = getStoredIdentity();
  if (typeof identity?.user.id !== "number") return null;
  return { userId: identity.user.id, clubId: identity.club?.id ?? null };
}

/** Faux dès que l'un des deux est inconnu. */
export function isSameOwner(a: QueueOwner | null | undefined, b: QueueOwner | null | undefined): boolean {
  return Boolean(a && b && a.userId === b.userId && a.clubId === b.clubId);
}

const listeners = new Set<() => void>();

export function subscribeToOfflineQueues(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function notifyOfflineQueues(): void {
  listeners.forEach((listener) => listener());
}
