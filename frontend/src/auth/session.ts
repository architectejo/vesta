/**
 * Jeton de session de CET onglet (CDC 7.4, CLAUDE.md §2.7 : « Session
 * propre à chaque onglet »). `sessionStorage` est déjà, par nature, isolé
 * par onglet (contrairement à `localStorage`, partagé entre onglets d'une
 * même origine) : c'est le mécanisme retenu pour cette raison précise,
 * pas seulement par commodité.
 *
 * Module séparé de `api/client.ts` pour éviter tout import circulaire entre
 * la couche HTTP et le contexte React d'authentification (`AuthContext`).
 */

const ACCESS_KEY = "vesta:access";
const REFRESH_KEY = "vesta:refresh";
const IDENTITY_KEY = "vesta:identity";
// Jetons de renouvellement déjà remplacés (donc en liste noire, inutilisables
// auprès de l'API) de la session de cet onglet : ils servent uniquement à
// reconnaître un onglet dupliqué resté en arrière (voir `sessionSync.ts`).
const ANCESTORS_KEY = "vesta:refresh-ancestors";
/** 8 h d'activité continue = environ 32 renouvellements de 15 minutes. */
const MAX_ANCESTORS = 64;

/**
 * Aucun point d'accès « qui suis-je ? » léger n'existe côté API (voir
 * `backend/apps/accounts/urls.py`) pour re-authentifier l'utilisateur d'un
 * onglet après un simple rechargement de page. À défaut, l'interface
 * conserve un instantané non sensible (identifiant, nom, club) de la
 * réponse de connexion dans `sessionStorage`, à côté des jetons : ni plus
 * ni moins exposé que le jeton d'accès déjà stocké au même endroit. Un
 * rechargement revérifie quand même l'état réel (mot de passe à changer,
 * CGU en attente) auprès de l'API dès que possible (voir `AuthProvider`) —
 * ce n'est qu'un point de départ d'affichage, jamais une source de vérité
 * pour une décision de sécurité.
 */
export interface StoredIdentity {
  user: {
    id: number;
    email: string;
    first_name: string;
    last_name: string;
    is_superuser: boolean;
    must_change_password: boolean;
    preferred_theme: string;
  };
  club: { id: number; slug: string; name: string; logo: string | null; primary_color: string; secondary_color: string } | null;
}

type Listener = () => void;
const listeners = new Set<Listener>();

function notify(): void {
  listeners.forEach((listener) => listener());
}

export function subscribeToSession(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getAccessToken(): string | null {
  if (typeof window === "undefined") return null;
  return window.sessionStorage.getItem(ACCESS_KEY);
}

export function getRefreshToken(): string | null {
  if (typeof window === "undefined") return null;
  return window.sessionStorage.getItem(REFRESH_KEY);
}

export function getRefreshAncestors(): string[] {
  if (typeof window === "undefined") return [];
  try {
    const parsed: unknown = JSON.parse(window.sessionStorage.getItem(ANCESTORS_KEY) ?? "[]");
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : [];
  } catch {
    return [];
  }
}

/** Ouverture d'une session (connexion) : aucune filiation avec la précédente. */
export function setSessionTokens(tokens: { access: string; refresh: string }): void {
  window.sessionStorage.removeItem(ANCESTORS_KEY);
  window.sessionStorage.setItem(ACCESS_KEY, tokens.access);
  window.sessionStorage.setItem(REFRESH_KEY, tokens.refresh);
  notify();
}

/** Renouvellement de la même session : `replaced` = jetons remplacés, du plus ancien au plus récent. */
export function rotateSessionTokens(tokens: { access: string; refresh: string }, replaced: string[]): void {
  const ancestors = [...new Set([...getRefreshAncestors(), ...replaced])].slice(-MAX_ANCESTORS);
  window.sessionStorage.setItem(ANCESTORS_KEY, JSON.stringify(ancestors));
  window.sessionStorage.setItem(ACCESS_KEY, tokens.access);
  window.sessionStorage.setItem(REFRESH_KEY, tokens.refresh);
  notify();
}

export function setAccessToken(access: string): void {
  window.sessionStorage.setItem(ACCESS_KEY, access);
  notify();
}

export function clearSessionTokens(): void {
  window.sessionStorage.removeItem(ACCESS_KEY);
  window.sessionStorage.removeItem(REFRESH_KEY);
  window.sessionStorage.removeItem(IDENTITY_KEY);
  window.sessionStorage.removeItem(ANCESTORS_KEY);
  notify();
}

export function hasSession(): boolean {
  return getAccessToken() !== null;
}

export function getStoredIdentity(): StoredIdentity | null {
  if (typeof window === "undefined") return null;
  const raw = window.sessionStorage.getItem(IDENTITY_KEY);
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    // Valeur périmée ou tronquée (ancienne version, stockage modifié) : sans
    // utilisateur identifiable, on la traite comme absente plutôt que de
    // laisser l'application planter sur `user.id`.
    if (
      typeof parsed !== "object" ||
      parsed === null ||
      typeof (parsed as { user?: unknown }).user !== "object" ||
      (parsed as { user?: unknown }).user === null
    ) {
      return null;
    }
    return parsed as StoredIdentity;
  } catch {
    return null;
  }
}

export function setStoredIdentity(identity: StoredIdentity): void {
  window.sessionStorage.setItem(IDENTITY_KEY, JSON.stringify(identity));
  notify();
}
