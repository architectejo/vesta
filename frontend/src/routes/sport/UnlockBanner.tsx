import { useState } from "react";
import { ApiError } from "../../api/client";
import { unlockEvent, type EventCommon } from "../../api/sport";
import { Banner, Button, Modal, TextArea, useToast } from "../../design-system";

/**
 * Déverrouillage d'un événement verrouillé par le Superuser (CDC 4.7).
 * Affiché seulement si l'API renvoie `can_unlock`.
 */
export function UnlockBanner({
  kind,
  event,
  onUnlocked,
}: {
  kind: "session" | "match";
  event: Pick<EventCommon, "id" | "can_unlock">;
  /** Recharge le détail de l'événement. */
  onUnlocked: () => void;
}) {
  const { showToast } = useToast();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);

  if (!event.can_unlock) return null;

  async function handleConfirm(): Promise<void> {
    if (!reason.trim()) {
      setError("Indiquez le motif du déverrouillage.");
      return;
    }
    setSubmitting(true);
    setError(undefined);
    try {
      await unlockEvent(event.id, reason.trim());
      setOpen(false);
      showToast(kind === "session" ? "Séance déverrouillée." : "Match déverrouillé.");
      onUnlocked();
    } catch (err) {
      setError(err instanceof ApiError ? err.detail : "Déverrouillage impossible. Réessayez.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <>
      <Banner
        variant="readonly"
        action={
          <Button
            size="sm"
            variant="secondary"
            onClick={() => {
              setReason("");
              setError(undefined);
              setOpen(true);
            }}
          >
            Déverrouiller
          </Button>
        }
      >
        {kind === "session" ? "Cette séance est verrouillée." : "Ce match est verrouillé."}
      </Banner>
      <Modal
        open={open}
        onClose={() => setOpen(false)}
        title={kind === "session" ? "Déverrouiller la séance" : "Déverrouiller le match"}
        size="md"
        isSubmitting={submitting}
        confirmLabel="Déverrouiller"
        onConfirm={() => void handleConfirm()}
      >
        <div className="space-y-3">
          <p className="text-sm text-text">
            Le déverrouillage vaut jusqu'au re-verrouillage, au plus tard à minuit (heure du club). Le motif est
            enregistré dans le journal.
          </p>
          {error ? <Banner variant="danger">{error}</Banner> : null}
          <TextArea label="Motif du déverrouillage" value={reason} onChange={setReason} />
        </div>
      </Modal>
    </>
  );
}
