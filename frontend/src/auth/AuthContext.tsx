import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { login as apiLogin, logout as apiLogout } from "../api/auth";
import type { ClubSummary, LoginSuccess, UserSummary } from "../api/auth";
import type { ClubCreationSuccess } from "../api/clubs";
import {
  eraseUnsentHealthData,
  hasUnsentEntries,
  summarizeUnsentEntries,
  type UnsentEntries,
} from "../hooks/offlineQueueLogout";
import { clearAllChronoDrafts } from "../routes/sport/performance/chronoDraft";
import {
  clearSessionTokens,
  getAccessToken,
  getRefreshAncestors,
  getRefreshToken,
  getStoredIdentity,
  setSessionTokens,
  setStoredIdentity,
  subscribeToSession,
} from "./session";
import { LogoutUnsentDialog } from "./LogoutUnsentDialog";
import { tabSync } from "./sessionSync";
import { setActiveSupportSession } from "./supportSession";

export interface AuthState {
  status: "anonymous" | "authenticated";
  user: UserSummary | null;
  club: ClubSummary | null;
}

interface AuthContextValue extends AuthState {
  /** Après connexion ou création de club : ouvre la session de cet onglet. */
  applySession: (result: LoginSuccess | ClubCreationSuccess) => void;
  /** Mise à jour locale après un changement de mot de passe forcé réussi. */
  markPasswordChanged: () => void;
  /** Mise à jour locale après un changement d'email (onglet « Identifiant »). */
  updateEmail: (email: string) => void;
  /**
   * Après un changement de mot de passe : l'API révoque alors tous les jetons de
   * renouvellement, y compris celui de cet onglet. On rouvre sa session avec le
   * nouveau mot de passe, sinon il serait déconnecté dans les 15 minutes.
   */
  reopenSession: (newPassword: string) => Promise<void>;
  /**
   * Déconnexion volontaire de cet onglet (révoque aussi le jeton côté API si
   * possible). S'il reste des saisies non envoyées, demande d'abord
   * confirmation, puis efface les déclarations de blessure (10.3 n° 199).
   * `before` : action à faire après la confirmation, avant la déconnexion.
   * Renvoie `false` si l'utilisateur a annulé : rien n'a changé.
   */
  logout: (before?: () => Promise<unknown>) => Promise<boolean>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

function readState(): AuthState {
  const identity = getStoredIdentity();
  if (!getAccessToken() || !identity) {
    return { status: "anonymous", user: null, club: null };
  }
  return { status: "authenticated", user: identity.user, club: identity.club };
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<AuthState>(() => readState());

  useEffect(() => subscribeToSession(() => setState(readState())), []);

  const [logoutPrompt, setLogoutPrompt] = useState<{ entries: UnsentEntries; confirmed: boolean } | null>(null);
  const answerRef = useRef<((confirmed: boolean) => void) | null>(null);
  const loggingOutRef = useRef(false);

  const answerPrompt = useCallback((confirmed: boolean) => {
    const answer = answerRef.current;
    if (!answer) return;
    answerRef.current = null;
    setLogoutPrompt((prompt) => (prompt && confirmed ? { ...prompt, confirmed } : null));
    answer(confirmed);
  }, []);

  // Session fermée pendant la question (expiration) : ce n'est plus une
  // déconnexion volontaire, tout est conservé.
  useEffect(
    () =>
      subscribeToSession(() => {
        if (!getAccessToken()) answerPrompt(false);
      }),
    [answerPrompt],
  );

  const applySession = useCallback((result: LoginSuccess | ClubCreationSuccess) => {
    // Une session de support laissée par le compte précédent de l'onglet ne
    // doit pas survivre à une nouvelle connexion.
    if (getStoredIdentity()?.user.id !== result.user.id) setActiveSupportSession(null);
    setSessionTokens({ access: result.access, refresh: result.refresh });
    setStoredIdentity({ user: result.user, club: result.club as ClubSummary | null });
  }, []);

  const markPasswordChanged = useCallback(() => {
    const identity = getStoredIdentity();
    if (!identity) return;
    setStoredIdentity({ ...identity, user: { ...identity.user, must_change_password: false } });
  }, []);

  const updateEmail = useCallback((email: string) => {
    const identity = getStoredIdentity();
    if (!identity) return;
    setStoredIdentity({ ...identity, user: { ...identity.user, email } });
  }, []);

  const reopenSession = useCallback(
    async (newPassword: string) => {
      const identity = getStoredIdentity();
      if (!identity) return;
      try {
        const result = await apiLogin({
          email: identity.user.email,
          password: newPassword,
          club_slug: identity.club?.slug,
        });
        if (result.user.id === identity.user.id) applySession(result);
      } catch {
        // Le mot de passe est bien changé ; au pire la session se fermera au
        // prochain renouvellement et l'utilisateur se reconnectera.
      }
    },
    [applySession],
  );

  const closeSession = useCallback(async () => {
    const refresh = getRefreshToken();
    const held = refresh ? [...getRefreshAncestors(), refresh] : [];
    setActiveSupportSession(null);
    try {
      if (refresh) await apiLogout(() => getRefreshToken() ?? refresh);
    } catch {
      // La déconnexion locale doit réussir même si l'appel réseau échoue
      // (CDC 7.1 : « Se déconnecter » reste toujours une issue disponible).
    } finally {
      // Les onglets dupliqués de cette même session se ferment avec elle.
      const latest = getRefreshToken();
      tabSync.announceEnd([...held, ...getRefreshAncestors(), ...(latest ? [latest] : [])]);
      clearSessionTokens();
      // Téléphone partagé : aucun chrono non enregistré ne survit à la déconnexion.
      clearAllChronoDrafts();
    }
  }, []);

  const logout = useCallback(
    async (before?: () => Promise<unknown>) => {
      if (loggingOutRef.current) return false;
      loggingOutRef.current = true;
      try {
        const userId = getStoredIdentity()?.user.id;
        if (userId !== undefined) {
          const entries = summarizeUnsentEntries(userId);
          if (hasUnsentEntries(entries)) {
            const confirmed = await new Promise<boolean>((resolve) => {
              answerRef.current = resolve;
              setLogoutPrompt({ entries, confirmed: false });
            });
            if (!confirmed) return false;
          }
        }
        // Avant tout appel réseau : rien d'annoncé comme effacé ne doit plus
        // pouvoir partir, ni survivre à un onglet fermé pendant l'appel.
        const undoErase = userId === undefined ? undefined : eraseUnsentHealthData(userId);
        try {
          await before?.();
        } catch (error) {
          // Pas de déconnexion : « rien n'a changé », les saisies reviennent.
          undoErase?.();
          throw error;
        }
        await closeSession();
        return true;
      } finally {
        loggingOutRef.current = false;
        setLogoutPrompt(null);
      }
    },
    [closeSession],
  );

  const value = useMemo<AuthContextValue>(
    () => ({ ...state, applySession, markPasswordChanged, updateEmail, reopenSession, logout }),
    [state, applySession, markPasswordChanged, updateEmail, reopenSession, logout],
  );

  return (
    <AuthContext.Provider value={value}>
      {children}
      <LogoutUnsentDialog
        entries={logoutPrompt?.entries ?? null}
        loading={logoutPrompt?.confirmed ?? false}
        onConfirm={() => answerPrompt(true)}
        onCancel={() => answerPrompt(false)}
      />
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error("useAuth doit être utilisé à l'intérieur d'un <AuthProvider>.");
  }
  return ctx;
}
