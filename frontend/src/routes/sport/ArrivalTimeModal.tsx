import { useState } from "react";
import { Modal } from "../../design-system";
import { combineDateTimeToIso } from "./sportTime";

export interface ArrivalTimeModalProps {
  playerName: string;
  kind: "session" | "match";
  /** Date de l'événement « AAAA-MM-JJ » : l'heure saisie est rattachée à ce jour. */
  eventDate: string;
  timeZone: string | undefined;
  onClose: () => void;
  /** Renvoie le message d'erreur à afficher, ou `undefined` si la modale peut se fermer. */
  onSubmit: (arrivedAt: string) => Promise<string | undefined>;
}

/** Saisie de l'heure d'arrivée sur un événement d'un jour passé (CDC 10.3 n° 194). */
export function ArrivalTimeModal({ playerName, kind, eventDate, timeZone, onClose, onSubmit }: ArrivalTimeModalProps) {
  const [time, setTime] = useState("");
  const [error, setError] = useState<string | undefined>(undefined);
  const [submitting, setSubmitting] = useState(false);

  async function handleConfirm(): Promise<void> {
    if (!time) {
      setError("Saisissez l'heure d'arrivée.");
      return;
    }
    setSubmitting(true);
    setError(undefined);
    const message = await onSubmit(combineDateTimeToIso(eventDate, time, timeZone));
    setSubmitting(false);
    if (message) setError(message);
    else onClose();
  }

  return (
    <Modal
      open
      onClose={onClose}
      title={`Arrivée de ${playerName}`}
      size="sm"
      isSubmitting={submitting}
      confirmLabel="Pointer"
      confirmLoadingLabel="Pointage…"
      onConfirm={() => void handleConfirm()}
    >
      <label className="block text-sm font-medium text-text">
        Heure d'arrivée
        <input
          type="time"
          value={time}
          onChange={(e) => setTime(e.target.value)}
          className="mt-1 h-control-md w-full rounded-sm border border-border-strong bg-surface px-3 text-base"
        />
      </label>
      <p className="mt-1 text-xs text-text-muted">
        L'heure doit être comprise dans la journée {kind === "session" ? "de la séance" : "du match"}.
      </p>
      {error ? (
        <p role="alert" className="mt-3 text-sm text-status-danger-fg">
          {error}
        </p>
      ) : null}
    </Modal>
  );
}
