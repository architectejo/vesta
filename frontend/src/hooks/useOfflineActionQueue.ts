import { useCallback, useEffect, useRef, useState } from "react";
import { subscribeToSession } from "../auth/session";
import { getCurrentOwner, isSameOwner, notifyOfflineQueues, type QueueOwner } from "./offlineQueueOwner";

/**
 * File d'actions locale horodatée (CDC 6.6 : pointage, incidents, feuille
 * de match). Chaque action est écrite dans `localStorage` avec son heure
 * réelle de saisie (`createdAt`), puis rejouée dans l'ordre au retour du
 * réseau. Générique : chaque écran fournit son propre `processItem`
 * (appelle la bonne fonction `api/sport.ts`) et sa propre clé de stockage.
 *
 * Distinction volontaire entre les deux échecs possibles d'un envoi
 * (CLAUDE.md §5 : aucune règle métier ici, seulement de l'orchestration) :
 * - échec réseau (`ApiError.status === 0`) : l'action reste en file, on
 *   réessaiera plus tard, sans qu'aucune autre action ne soit tentée
 *   avant elle (ordre conservé) ;
 * - refus métier de l'API (400/403/409, ex. joueur devenu non
 *   sélectionnable) : l'action est retirée de la file et `onRejected` est
 *   appelé avec le message renvoyé par l'API, jamais reconstruit ici ;
 * - session expirée (401) : ce n'est pas un refus, l'action reste en file.
 *
 * Chaque action est rattachée à l'utilisateur et au club qui l'ont saisie.
 * Elle n'est montrée et rejouée que sous cette même identité. Les actions
 * d'un autre compte, ou sans auteur connu (antérieures à ce rattachement),
 * sont conservées sans jamais être envoyées. Une session expirée n'efface rien ;
 * la déconnexion volontaire efface seulement les déclarations de blessure de
 * l'utilisateur (voir `offlineQueueLogout`, 10.3 n° 199).
 */

export interface QueueItem<TPayload> {
  id: string;
  createdAt: string;
  payload: TPayload;
  owner?: QueueOwner | null;
}

interface ApiErrorLike {
  status: number;
  detail: string;
}

function isApiErrorLike(error: unknown): error is ApiErrorLike {
  return typeof error === "object" && error !== null && "status" in error && "detail" in error;
}

export interface UseOfflineActionQueueOptions<TPayload> {
  storageKey: string;
  processItem: (payload: TPayload) => Promise<void>;
  onRejected?: (payload: TPayload, message: string, owner: QueueOwner | null) => void;
  retryIntervalMs?: number;
}

export interface UseOfflineActionQueueResult<TPayload> {
  pendingCount: number;
  /** Actions de l'utilisateur connecté encore en file, dans l'ordre — utile
   * pour un affichage local
   * optimiste ou pour `SyncIndicator`. */
  items: QueueItem<TPayload>[];
  isOnline: boolean;
  isSyncing: boolean;
  /** Horodatage local (ce n'est qu'un repère d'affichage, jamais une règle). */
  enqueue: (payload: TPayload) => QueueItem<TPayload>;
  retryNow: () => void;
}

/** `null` : stockage illisible (la copie en mémoire fait alors foi). */
function readQueue<TPayload>(storageKey: string): QueueItem<TPayload>[] | null {
  try {
    const raw = window.localStorage.getItem(storageKey);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as QueueItem<TPayload>[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return null;
  }
}

function writeQueue<TPayload>(storageKey: string, items: QueueItem<TPayload>[]): boolean {
  try {
    window.localStorage.setItem(storageKey, JSON.stringify(items));
    return true;
  } catch {
    // Stockage indisponible (navigation privée, quota) : dégrade sans
    // planter — la file vit alors en mémoire pour la session en cours.
    return false;
  }
}

function ownedItems<TPayload>(items: QueueItem<TPayload>[]): QueueItem<TPayload>[] {
  const owner = getCurrentOwner();
  return items.filter((item) => isSameOwner(item.owner, owner));
}

function newId(): string {
  return typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

export function useOfflineActionQueue<TPayload>({
  storageKey,
  processItem,
  onRejected,
  retryIntervalMs = 15_000,
}: UseOfflineActionQueueOptions<TPayload>): UseOfflineActionQueueResult<TPayload> {
  const [allItems, setAllItems] = useState<QueueItem<TPayload>[]>(() => readQueue<TPayload>(storageKey) ?? []);
  const [isOnline, setIsOnline] = useState(() => (typeof navigator === "undefined" ? true : navigator.onLine));
  const [isSyncing, setIsSyncing] = useState(false);
  const processItemRef = useRef(processItem);
  processItemRef.current = processItem;
  const onRejectedRef = useRef(onRejected);
  onRejectedRef.current = onRejected;
  const flushingRef = useRef(false);
  const allRef = useRef(allItems);
  const memoryOnlyRef = useRef(false);
  // Dernière identité connue : une saisie qui aboutit juste après la fermeture
  // de la session reste attribuée à son auteur.
  const lastOwnerRef = useRef<QueueOwner | null>(null);
  lastOwnerRef.current = getCurrentOwner() ?? lastOwnerRef.current;

  // Le stockage est partagé entre onglets (et comptes) : on le relit avant
  // chaque écriture pour ne jamais écraser la saisie d'un autre.
  const load = useCallback((): QueueItem<TPayload>[] => {
    if (!memoryOnlyRef.current) {
      const stored = readQueue<TPayload>(storageKey);
      if (stored) allRef.current = stored;
    }
    return allRef.current;
  }, [storageKey]);

  const persist = useCallback(
    (next: QueueItem<TPayload>[]) => {
      allRef.current = next;
      setAllItems(next);
      memoryOnlyRef.current = !writeQueue(storageKey, next);
      notifyOfflineQueues();
    },
    [storageKey],
  );

  const remove = useCallback((id: string) => persist(load().filter((item) => item.id !== id)), [load, persist]);

  const flush = useCallback(async () => {
    if (flushingRef.current) return;
    if (typeof navigator !== "undefined" && !navigator.onLine) return;
    flushingRef.current = true;
    setIsSyncing(true);
    try {
      // Traitement séquentiel : préserve l'ordre d'horodatage (important
      // pour le pointage, dont l'ordre d'arrivée alimente l'alternance
      // A/B, 10.2 n° 7).
      for (;;) {
        // Identité relue avant chaque envoi : jamais sous un autre compte.
        const next = ownedItems(load())[0];
        if (!next) break;
        try {
          await processItemRef.current(next.payload);
          remove(next.id);
        } catch (error) {
          if (isApiErrorLike(error) && error.status !== 0 && error.status !== 401) {
            // Refus métier : on retire l'action et on prévient l'appelant,
            // mais on continue avec les suivantes.
            remove(next.id);
            onRejectedRef.current?.(next.payload, error.detail, next.owner ?? null);
            continue;
          }
          // Échec réseau, session expirée (ou inattendu) : on s'arrête,
          // l'action reste en file pour la prochaine tentative.
          break;
        }
      }
    } finally {
      flushingRef.current = false;
      setIsSyncing(false);
    }
  }, [load, remove]);

  useEffect(() => subscribeToSession(() => setAllItems([...load()])), [load]);

  // File modifiée par un autre onglet (envoi, effacement à la déconnexion).
  useEffect(() => {
    function handleStorage(event: StorageEvent) {
      if (event.key === null || event.key === storageKey) setAllItems([...load()]);
    }
    window.addEventListener("storage", handleStorage);
    return () => window.removeEventListener("storage", handleStorage);
  }, [load, storageKey]);

  useEffect(() => {
    function handleOnline() {
      setIsOnline(true);
      void flush();
    }
    function handleOffline() {
      setIsOnline(false);
    }
    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);
    return () => {
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
    };
  }, [flush]);

  useEffect(() => {
    setAllItems(load());
    void flush();
    const interval = window.setInterval(() => {
      if (ownedItems(load()).length > 0) void flush();
    }, retryIntervalMs);
    return () => window.clearInterval(interval);
  }, [load, flush, retryIntervalMs]);

  const enqueue = useCallback(
    (payload: TPayload): QueueItem<TPayload> => {
      const item: QueueItem<TPayload> = {
        id: newId(),
        createdAt: new Date().toISOString(),
        payload,
        // Identifiants seulement : aucun jeton ni donnée de profil.
        owner: getCurrentOwner() ?? lastOwnerRef.current,
      };
      persist([...load(), item]);
      void flush();
      return item;
    },
    [load, persist, flush],
  );

  const retryNow = useCallback(() => {
    void flush();
  }, [flush]);

  const items = ownedItems(allItems);
  return { pendingCount: items.length, items, isOnline, isSyncing, enqueue, retryNow };
}
