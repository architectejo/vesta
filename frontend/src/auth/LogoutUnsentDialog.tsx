import { ConfirmDialog } from "../design-system";
import type { UnsentEntries } from "../hooks/offlineQueueLogout";

function count(n: number, one: string, many: string): string {
  return `${n} ${n > 1 ? many : one}`;
}

/**
 * Avertissement avant une déconnexion volontaire quand des saisies n'ont pas
 * été envoyées (CDC 6.6, 10.3 n° 199). `entries` à `null` : modale fermée.
 */
export function LogoutUnsentDialog({
  entries,
  loading,
  onConfirm,
  onCancel,
}: {
  entries: UnsentEntries | null;
  loading: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  if (!entries) return null;
  const { injuries, attendances, measures, refusedMeasures } = entries;
  const kept = [
    attendances > 0 ? count(attendances, "pointage non envoyé", "pointages non envoyés") : null,
    measures > 0 ? count(measures, "mesure de performance non envoyée", "mesures de performance non envoyées") : null,
    refusedMeasures > 0
      ? `${count(refusedMeasures, "mesure refusée", "mesures refusées")} par le serveur (sans la raison du refus)`
      : null,
  ].filter((line): line is string => line !== null);

  return (
    <ConfirmDialog
      open
      title="Se déconnecter ?"
      description={
        <div className="space-y-3">
          <p>Des saisies faites sur cet appareil n'ont pas encore été envoyées.</p>
          {injuries > 0 ? (
            <div>
              <p className="font-medium text-status-danger-fg">Sera effacé de cet appareil</p>
              <p>
                {count(injuries, "déclaration de blessure non envoyée", "déclarations de blessure non envoyées")}. Le
                Médecin ne {injuries > 1 ? "les" : "la"} recevra pas.
              </p>
            </div>
          ) : null}
          {kept.length > 0 ? (
            <div>
              <p className="font-medium text-text">Restera sur cet appareil, rattaché à votre compte</p>
              <ul className="list-disc pl-5">
                {kept.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
              <p className="mt-1">Rien ne sera envoyé sous un autre compte.</p>
            </div>
          ) : null}
          <p>Pour envoyer vos saisies d'abord, annulez puis ouvrez la page concernée avec du réseau.</p>
        </div>
      }
      confirmLabel="Se déconnecter"
      danger={injuries > 0}
      loading={loading}
      loadingLabel="Déconnexion…"
      onConfirm={onConfirm}
      onCancel={onCancel}
    />
  );
}
