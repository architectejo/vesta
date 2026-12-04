/**
 * Onglet dupliqué (ou lien ouvert dans un nouvel onglet) : le navigateur copie
 * `sessionStorage`, les deux onglets détiennent donc le même jeton de
 * renouvellement. La rotation avec liste noire faite par l'un rendrait le jeton
 * de l'autre inutilisable et le déconnecterait. Ce module transmet le nouveau
 * couple aux seuls onglets qui détiennent exactement le jeton remplacé.
 *
 * Le canal `BroadcastChannel` est ouvert à toute l'origine : aucun jeton n'y
 * circule en clair. Chaque message est adressé par une empreinte du jeton
 * détenu et chiffré (AES-GCM) avec une clé dérivée de ce jeton. Un onglet
 * connecté séparément (CDC 7.4 : « chaque onglet demande sa propre
 * connexion »), même avec le même compte, a un autre jeton : il ne peut ni
 * lire ni appliquer.
 *
 * Rien n'est écrit en dehors de la mémoire et du `sessionStorage` de l'onglet.
 * Sans `BroadcastChannel` ou `crypto.subtle` (page servie sans HTTPS hors
 * `localhost`), aucun partage : chaque onglet reste seul.
 */

import {
  clearSessionTokens,
  getAccessToken,
  getRefreshAncestors,
  getRefreshToken,
  rotateSessionTokens,
} from "./session";
import { setActiveSupportSession } from "./supportSession";

const CHANNEL_NAME = "vesta:session-sync";
/** Attente maximale de la réponse d'un onglet dupliqué avant de conclure. */
const SUCCESSOR_TIMEOUT_MS = 1000;

export interface SessionPort {
  getAccess(): string | null;
  getRefresh(): string | null;
  getAncestors(): string[];
  rotate(tokens: { access: string; refresh: string }, replaced: string[]): void;
  end(): void;
}

type Payload = { kind: "rotated"; access: string; refresh: string; replaced: string[] } | { kind: "ended" };

type SealedMessage = { type: "sealed"; to: string; iv: Uint8Array<ArrayBuffer>; data: ArrayBuffer };
type Message = { type: "query"; to: string } | SealedMessage;

export interface TabSync {
  /** Signale l'appel de renouvellement en cours : les réponses aux autres onglets l'attendent. */
  trackRotation(call: Promise<unknown>): void;
  /** Le jeton `replaced` vient d'être remplacé dans cet onglet. */
  announceRotation(replaced: string): void;
  /** Déconnexion volontaire : ferme les copies de cette session. */
  announceEnd(held: string[]): void;
  /** Demande le successeur d'un jeton refusé. `true` si cet onglet n'est plus sur ce jeton. */
  requestSuccessor(refused: string): Promise<boolean>;
  close(): void;
}

async function digest(label: string, token: string): Promise<ArrayBuffer> {
  return crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${label}:${token}`));
}

async function addressOf(token: string): Promise<string> {
  const bytes = new Uint8Array(await digest("vesta-address", token));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function keyOf(token: string): Promise<CryptoKey> {
  return crypto.subtle.importKey("raw", await digest("vesta-key", token), "AES-GCM", false, ["encrypt", "decrypt"]);
}

const NO_SYNC: TabSync = {
  trackRotation: () => undefined,
  announceRotation: () => undefined,
  announceEnd: () => undefined,
  requestSuccessor: () => Promise.resolve(false),
  close: () => undefined,
};

export function createTabSync(session: SessionPort): TabSync {
  if (typeof BroadcastChannel === "undefined" || typeof crypto === "undefined" || !crypto.subtle) return NO_SYNC;

  const channel = new BroadcastChannel(CHANNEL_NAME);
  const waiters = new Set<() => void>();
  let pendingRotation: Promise<unknown> = Promise.resolve();
  // Les messages chiffrés sont appliqués dans l'ordre d'arrivée.
  let inbox: Promise<void> = Promise.resolve();
  let closed = false;

  function post(message: Message): void {
    if (!closed) channel.postMessage(message);
  }

  async function seal(token: string, payload: Payload): Promise<void> {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const data = await crypto.subtle.encrypt(
      { name: "AES-GCM", iv },
      await keyOf(token),
      new TextEncoder().encode(JSON.stringify(payload)),
    );
    post({ type: "sealed", to: await addressOf(token), iv, data });
  }

  /** Envoie le couple courant à qui détient encore `held`, un de nos jetons remplacés. */
  async function sendSuccessor(held: string): Promise<void> {
    const access = session.getAccess();
    const refresh = session.getRefresh();
    const ancestors = session.getAncestors();
    const from = ancestors.indexOf(held);
    if (!access || !refresh || from === -1) return;
    await seal(held, { kind: "rotated", access, refresh, replaced: ancestors.slice(from) });
  }

  async function answer(to: string): Promise<void> {
    await pendingRotation.catch(() => undefined);
    for (const ancestor of session.getAncestors()) {
      if ((await addressOf(ancestor)) === to) return sendSuccessor(ancestor);
    }
  }

  async function receive(message: SealedMessage): Promise<void> {
    const held = session.getRefresh();
    if (!held || (await addressOf(held)) !== message.to) return;
    const clear = await crypto.subtle.decrypt({ name: "AES-GCM", iv: message.iv }, await keyOf(held), message.data);
    const payload = JSON.parse(new TextDecoder().decode(clear)) as Payload;
    // La session de cet onglet a pu changer pendant le déchiffrement.
    if (session.getRefresh() !== held) return;
    if (payload.kind === "ended") session.end();
    else session.rotate({ access: payload.access, refresh: payload.refresh }, payload.replaced);
    waiters.forEach((wake) => wake());
  }

  channel.onmessage = (event: MessageEvent<Message>) => {
    const message = event.data;
    if (message?.type === "query") {
      void answer(message.to).catch(() => undefined);
    } else if (message?.type === "sealed") {
      inbox = inbox.then(() => receive(message)).catch(() => undefined);
    }
  };

  return {
    trackRotation(call) {
      pendingRotation = call;
    },
    announceRotation(replaced) {
      void sendSuccessor(replaced).catch(() => undefined);
    },
    announceEnd(held) {
      for (const token of new Set(held)) void seal(token, { kind: "ended" }).catch(() => undefined);
    },
    async requestSuccessor(refused) {
      const to = await addressOf(refused);
      if (session.getRefresh() !== refused) return true;
      return new Promise<boolean>((resolve) => {
        const finish = () => {
          clearTimeout(timer);
          waiters.delete(finish);
          resolve(session.getRefresh() !== refused);
        };
        const timer = setTimeout(finish, SUCCESSOR_TIMEOUT_MS);
        waiters.add(finish);
        post({ type: "query", to });
      });
    },
    close() {
      closed = true;
      channel.close();
    },
  };
}

/** Synchronisation de l'onglet courant, à l'écoute dès le chargement de l'application. */
export const tabSync: TabSync = createTabSync({
  getAccess: getAccessToken,
  getRefresh: getRefreshToken,
  getAncestors: getRefreshAncestors,
  rotate: rotateSessionTokens,
  end: () => {
    setActiveSupportSession(null);
    clearSessionTokens();
  },
});
