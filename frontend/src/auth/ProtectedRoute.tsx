import type { ReactNode } from "react";
import { Navigate, useLocation } from "react-router-dom";
import { OnboardingGate } from "../routes/onboarding/OnboardingGate";
import { useAuth } from "./AuthContext";
import { useActiveSupportSession } from "./supportSession";

/**
 * Garde d'accès aux pages protégées. Redirige vers `/connexion` avec le
 * chemin demandé conservé dans `?suite=` (comptes-connexion.md §2 : « le
 * lien demandé est conservé [...] et rouvert après connexion »).
 */
export function ProtectedRoute({
  children,
  requireSuperuser = false,
  supportView,
}: {
  children: ReactNode;
  requireSuperuser?: boolean;
  /**
   * Vue servie à un Superuser pendant une session de support active (CDC 4.18,
   * 5.4). Réservé aux pages de séance et de match ; partout ailleurs, et sans
   * session, le Superuser reste renvoyé vers `/admin`.
   */
  supportView?: ReactNode;
}) {
  const { status, user } = useAuth();
  const supportSession = useActiveSupportSession();
  const location = useLocation();

  if (status === "anonymous") {
    const suite = encodeURIComponent(`${location.pathname}${location.search}`);
    return <Navigate to={`/connexion?suite=${suite}`} replace />;
  }

  if (requireSuperuser && !user?.is_superuser) {
    return <Navigate to="/" replace />;
  }

  if (!requireSuperuser && user?.is_superuser) {
    if (supportView && supportSession) return <OnboardingGate>{supportView}</OnboardingGate>;
    return <Navigate to="/admin" replace />;
  }

  return <OnboardingGate>{children}</OnboardingGate>;
}
