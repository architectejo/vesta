import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { endSupportSession } from "../../api/licences";
import {
  getActiveSupportSession,
  setActiveSupportSession,
  subscribeToSupportSession,
} from "../../auth/supportSession";
import { Banner, Button, useToast } from "../../design-system";
import { SupportEventPickerModal } from "./SupportEventPickerModal";

function minutesRemaining(expiresAt: string): number {
  return Math.max(0, Math.round((new Date(expiresAt).getTime() - Date.now()) / 60_000));
}

/**
 * Bandeau de session de support en Ghost Mode (superuser-espace.md §4.4).
 * « Séances et matchs » mène aux seules pages du club ouvertes au Superuser
 * pendant la session (déverrouillage d'un événement, CDC 4.7).
 */
export function SupportSessionBanner() {
  const { showToast } = useToast();
  const [session, setSession] = useState(() => getActiveSupportSession());
  const [ending, setEnding] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const queryClient = useQueryClient();

  const sessionRef = useRef(session);
  sessionRef.current = session;

  useEffect(
    () =>
      subscribeToSupportSession(() => {
        const next = getActiveSupportSession();
        if (!next) {
          // Les données du club ne restent pas en mémoire après la session.
          queryClient.removeQueries({ queryKey: ["support"] });
          const ended = sessionRef.current;
          // Fin à l'échéance : annoncée ici, quel que soit le minuteur qui l'a constatée.
          if (ended && new Date(ended.expiresAt).getTime() <= Date.now()) showToast("Session de support terminée.");
          sessionRef.current = null;
        }
        setSession(next);
      }),
    [queryClient, showToast],
  );

  useEffect(() => {
    if (!session) return;
    const timer = window.setInterval(() => {
      if (new Date(session.expiresAt).getTime() <= Date.now()) {
        setActiveSupportSession(null);
      } else {
        setSession({ ...session });
      }
    }, 30_000);
    return () => window.clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session?.id]);

  if (!session) return null;

  async function handleEnd(): Promise<void> {
    if (!session) return;
    setEnding(true);
    try {
      await endSupportSession(Number(session.id));
    } finally {
      setActiveSupportSession(null);
      showToast("Session de support terminée.");
      setEnding(false);
    }
  }

  const remaining = minutesRemaining(session.expiresAt);

  return (
    <>
    <Banner
      variant="support"
      action={
        <span className="flex flex-wrap gap-2">
          <Button variant="secondary" size="sm" onClick={() => setPickerOpen(true)}>
            Séances et matchs
          </Button>
          <Button variant="secondary" size="sm" loading={ending} onClick={() => void handleEnd()}>
            Terminer la session
          </Button>
        </span>
      }
    >
      Session de support — {session.clubName} — Motif : {session.reason} — reste {remaining} min
      {remaining <= 5 ? " · La session se termine dans 5 minutes." : ""}
    </Banner>
      {pickerOpen ? <SupportEventPickerModal session={session} onClose={() => setPickerOpen(false)} /> : null}
    </>
  );
}
