import { useState } from "react";
import { ApiError } from "../../api/client";
import { correctAttendanceTime, excuseSessionAttendance, type Attendance } from "../../api/sport";
import { Button, Modal, SegmentedControl, StatusBadge, TextField } from "../../design-system";
import type { StatusKey } from "../../design-system";
import { combineDateTimeToIso, formatTime, useClubTimeZone } from "./sportTime";

const EXCUSE_MOTIVES = [
  { value: "Blessé", label: "Blessé" },
  { value: "Voyage", label: "Voyage" },
  { value: "Autre", label: "Autre" },
] as const;

function statusKey(status: Attendance["status"]): StatusKey {
  if (status === "present") return "present";
  if (status === "late_absent") return "late";
  if (status === "excused_absent") return "excused";
  return "absent";
}

export interface AttendanceDetailModalProps {
  open: boolean;
  sessionId: number;
  attendance: Attendance;
  eventDate: string;
  arrivalRank: number | null;
  canCorrectTime: boolean;
  isLocked: boolean;
  onClose: () => void;
  onUpdated: () => void;
}

/** « Pointage de {nom} » (docs/ecrans/sport-seance.md §4.1). */
export function AttendanceDetailModal({
  open,
  sessionId,
  attendance,
  eventDate,
  arrivalRank,
  canCorrectTime,
  isLocked,
  onClose,
  onUpdated,
}: AttendanceDetailModalProps) {
  const tz = useClubTimeZone();
  const [mode, setMode] = useState<"view" | "excuse">("view");
  // Sans heure d'arrivée (absence excusée), le champ reste vide : jamais une
  // heure inventée qui transformerait l'absence en présence.
  const [time, setTime] = useState(formatTime(attendance.arrived_at, tz));
  // Aucun motif présélectionné : celui déjà enregistré peut être masqué à ce
  // lecteur (10.3 n° 200), il n'est remplacé que sur un choix explicite.
  const [motive, setMotive] = useState<(typeof EXCUSE_MOTIVES)[number]["value"] | null>(null);
  const [motiveError, setMotiveError] = useState<string | undefined>(undefined);
  const [detail, setDetail] = useState("");
  const [error, setError] = useState<string | undefined>(undefined);
  const [submitting, setSubmitting] = useState(false);

  const canEdit = canCorrectTime && !isLocked;
  const isExcused = attendance.status === "excused_absent";

  async function handleSaveTime(): Promise<void> {
    setError(undefined);
    if (!time) {
      setError("Saisissez l'heure d'arrivée.");
      return;
    }
    setSubmitting(true);
    try {
      await correctAttendanceTime(attendance.id, combineDateTimeToIso(eventDate, time, tz));
      onUpdated();
    } catch (err) {
      setError(err instanceof ApiError ? err.detail : "Une erreur est survenue. Réessayez.");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleExcuse(): Promise<void> {
    setError(undefined);
    if (!motive) {
      setMotiveError("Choisissez un motif.");
      return;
    }
    setSubmitting(true);
    try {
      await excuseSessionAttendance(sessionId, {
        membership_id: attendance.membership_id,
        reason: detail.trim() ? `${motive} : ${detail.trim()}` : motive,
      });
      onUpdated();
    } catch (err) {
      setError(err instanceof ApiError ? err.detail : "Une erreur est survenue. Réessayez.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={`Pointage de ${attendance.player.name}`}
      size="sm"
      isSubmitting={submitting}
      footer={
        canEdit ? (
          <>
            <Button variant="secondary" className="flex-1 sm:flex-none" onClick={onClose}>
              Annuler
            </Button>
            <Button
              variant="primary"
              className="flex-1 sm:flex-none"
              loading={submitting}
              onClick={() => void (mode === "excuse" ? handleExcuse() : handleSaveTime())}
            >
              Enregistrer
            </Button>
          </>
        ) : (
          <Button variant="secondary" className="flex-1 sm:flex-none" onClick={onClose}>
            Fermer
          </Button>
        )
      }
    >
      <div className="space-y-4">
        <div className="flex items-center justify-between">
          <div>
            <p className="text-sm text-text">
              Heure d'arrivée : {formatTime(attendance.arrived_at, tz) || "—"}
              {arrivalRank ? ` · rang #${arrivalRank}` : ""}
            </p>
            {isExcused && attendance.excused_reason ? (
              <p className="text-sm text-text-muted">Motif : {attendance.excused_reason}</p>
            ) : null}
          </div>
          <StatusBadge status={statusKey(attendance.status)} />
        </div>

        {canEdit ? (
          mode === "view" ? (
            <>
              <label className="block text-sm font-medium text-text">
                Heure d'arrivée
                <input
                  type="time"
                  className="mt-1 h-control-md w-full rounded-sm border border-border-strong bg-surface px-3 text-base"
                  value={time}
                  onChange={(e) => setTime(e.target.value)}
                />
              </label>
              <p className="text-xs text-text-muted">L'heure doit être comprise dans la journée de la séance.</p>
              <Button variant="secondary" size="sm" onClick={() => setMode("excuse")}>
                {isExcused ? "Remplacer le motif" : "Marquer absent excusé"}
              </Button>
            </>
          ) : (
            <div className="space-y-3 rounded-md border border-border p-3">
              <p className="text-xs text-text-muted">
                Seuls le joueur concerné et le Médecin lisent le motif.
                {isExcused ? " En enregistrant, vous remplacez le motif déjà saisi, même s'il ne vous est pas affiché." : ""}
              </p>
              <SegmentedControl
                label="Motif"
                value={motive}
                onChange={(value) => {
                  setMotive(value);
                  setMotiveError(undefined);
                }}
                options={[...EXCUSE_MOTIVES]}
                error={motiveError}
              />
              <TextField label="Précision" optional value={detail} onChange={setDetail} />
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  setMode("view");
                  setMotive(null);
                  setMotiveError(undefined);
                  setDetail("");
                }}
              >
                {isExcused ? "Garder le motif actuel" : "Annuler l'absence excusée"}
              </Button>
            </div>
          )
        ) : null}

        {error ? <p className="text-sm text-status-danger-fg">{error}</p> : null}
      </div>
    </Modal>
  );
}
