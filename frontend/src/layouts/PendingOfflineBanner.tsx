import { useEffect, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import { Banner, Button } from "../design-system";
import { subscribeToOfflineQueues } from "../hooks/offlineQueueOwner";
import { summarizeOfflineQueues, type PendingGroup } from "../hooks/offlineQueueSummary";

const UNKNOWN_SEEN_KEY = "vesta:offline-unknown-seen";

function GroupList({ groups }: { groups: PendingGroup[] }) {
  return (
    <span className="mt-1 block">
      {groups.map((group) => (
        <Link key={`${group.href}|${group.label}`} to={group.href} className="flex min-h-control-sm items-center underline">
          {group.label} ({group.count})
          {group.since ? ` · saisie du ${new Date(group.since).toLocaleDateString("fr-FR")}` : ""}
        </Link>
      ))}
    </span>
  );
}

const total = (groups: PendingGroup[]) => groups.reduce((sum, group) => sum + group.count, 0);

/**
 * Saisies hors connexion en attente (CDC 6.6), visibles dès la reconnexion
 * quelle que soit la page. Ouvrir la page concernée les envoie.
 */
export function PendingOfflineBanner() {
  const { pathname } = useLocation();
  const [, setVersion] = useState(0);
  const [unknownSeen, setUnknownSeen] = useState(() => window.sessionStorage.getItem(UNKNOWN_SEEN_KEY) === "1");

  useEffect(() => {
    const refresh = () => setVersion((v) => v + 1);
    window.addEventListener("storage", refresh);
    const unsubscribe = subscribeToOfflineQueues(refresh);
    return () => {
      window.removeEventListener("storage", refresh);
      unsubscribe();
    };
  }, []);

  const summary = summarizeOfflineQueues();
  // La page de l'événement a déjà son propre indicateur.
  const own = summary.own.filter((group) => group.href !== pathname);
  const unknownCount = unknownSeen ? 0 : summary.unknownCount;
  if (own.length === 0 && unknownCount === 0) return null;

  return (
    <div className="mb-3 space-y-2">
      {own.length > 0 ? (
        <Banner variant="warning">
          Saisies en attente d'envoi : {total(own)}. Ouvrez la page concernée pour les envoyer.
          <GroupList groups={own} />
        </Banner>
      ) : null}
      {unknownCount > 0 ? (
        <Banner
          variant="warning"
          action={
            <Button
              size="sm"
              variant="secondary"
              onClick={() => {
                window.sessionStorage.setItem(UNKNOWN_SEEN_KEY, "1");
                setUnknownSeen(true);
              }}
            >
              Compris
            </Button>
          }
        >
          Saisies sans auteur connu sur ce téléphone : {unknownCount}. Elles ne seront pas envoyées : vérifiez et
          ressaisissez si nécessaire.
        </Banner>
      ) : null}
    </div>
  );
}
