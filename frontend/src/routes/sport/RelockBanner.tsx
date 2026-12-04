import { useState } from "react";
import { ApiError } from "../../api/client";
import { relockEvent, type EventCommon } from "../../api/sport";
import { Banner, Button, ConfirmDialog, useToast } from "../../design-system";
import { useClubTimeZone } from "./sportTime";

function formatExpiry(iso: string, timeZone: string | undefined): string {
  return new Intl.DateTimeFormat("fr-FR", { dateStyle: "short", timeStyle: "short", timeZone }).format(new Date(iso));
}

/**
 * Fin de correction d'un événement déverrouillé (CDC 4.7 ; 10.3 n° 186).
 * Affiché seulement si l'API renvoie `can_relock`.
 */
export function RelockBanner({
  kind,
  event,
  onRelocked,
}: {
  kind: "session" | "match";
  event: Pick<EventCommon, "id" | "can_relock" | "unlock_expires_at" | "club_timezone">;
  /** Recharge le détail de l'événement. */
  onRelocked: () => void;
}) {
  const tz = useClubTimeZone(event.club_timezone);
  const { showToast } = useToast();
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);

  if (!event.can_relock) return null;

  async function handleConfirm(): Promise<void> {
    setSubmitting(true);
    setError(undefined);
    try {
      await relockEvent(event.id);
      setConfirmOpen(false);
      showToast(kind === "session" ? "Séance re-verrouillée." : "Match re-verrouillé.");
      onRelocked();
    } catch (err) {
      setError(err instanceof ApiError ? err.detail : "Re-verrouillage impossible. Réessayez.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <>
      <Banner
        variant="warning"
        action={
          <Button
            size="sm"
            variant="secondary"
            className="whitespace-nowrap"
            onClick={() => {
              setError(undefined);
              setConfirmOpen(true);
            }}
          >
            Re-verrouiller
          </Button>
        }
      >
        {kind === "session" ? "Séance déverrouillée" : "Match déverrouillé"}
        {event.unlock_expires_at ? ` jusqu'au ${formatExpiry(event.unlock_expires_at, tz)}` : ""}.
      </Banner>
      <ConfirmDialog
        open={confirmOpen}
        title={kind === "session" ? "Re-verrouiller cette séance ?" : "Re-verrouiller ce match ?"}
        description="Les corrections ne seront plus possibles sans un nouveau déverrouillage."
        confirmLabel="Confirmer le re-verrouillage"
        loadingLabel="Re-verrouillage…"
        danger={false}
        loading={submitting}
        error={error}
        onCancel={() => setConfirmOpen(false)}
        onConfirm={() => void handleConfirm()}
      />
    </>
  );
}
