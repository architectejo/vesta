import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { listMatches, listSessions } from "../../api/sport";
import type { ActiveSupportSession } from "../../auth/supportSession";
import { Button, EmptyState, Loader, Modal, StatusBadge, Tabs } from "../../design-system";
import { formatDateLong } from "../sport/sportTime";

const PAGE = 5;

interface Row {
  id: number;
  label: string;
  locked: boolean;
}

/** Choix d'une séance ou d'un match du club visé par la session de support. */
export function SupportEventPickerModal({
  session,
  onClose,
}: {
  session: ActiveSupportSession;
  onClose: () => void;
}) {
  const navigate = useNavigate();
  const [tab, setTab] = useState<"sessions" | "matches">("sessions");
  const [limit, setLimit] = useState(PAGE);

  const query = useQuery({
    queryKey: ["support", session.id, "events", tab, limit],
    queryFn: async (): Promise<{ rows: Row[]; more: boolean }> => {
      if (tab === "sessions") {
        const page = await listSessions({ limit });
        return {
          more: page.next_offset !== null,
          rows: page.results.map((s) => ({ id: s.id, label: `Séance · ${formatDateLong(s.event_date)}`, locked: s.is_locked })),
        };
      }
      const page = await listMatches({ limit });
      return {
        more: page.next_offset !== null,
        rows: page.results.map((m) => ({
          id: m.id,
          label: `Match contre ${m.opponent} · ${formatDateLong(m.event_date)}`,
          locked: m.is_locked,
        })),
      };
    },
  });

  return (
    <Modal open onClose={onClose} title="Séances et matchs" subtitle={session.clubName} size="md" hideFooter>
      <div className="space-y-3">
        <p className="text-sm text-text-muted">
          Lecture seule : sur une séance ou un match, vous pouvez uniquement déverrouiller puis re-verrouiller.
        </p>
        <Tabs
          label="Type d'événement"
          value={tab}
          onChange={(value) => {
            setTab(value);
            setLimit(PAGE);
          }}
          items={[
            { value: "sessions", label: "Séances" },
            { value: "matches", label: "Matchs" },
          ]}
        />
        {query.isLoading ? (
          <Loader loading variant="list" count={3} />
        ) : query.isError ? (
          <EmptyState variant="error" actionLabel="Réessayer" onAction={() => void query.refetch()} />
        ) : !query.data || query.data.rows.length === 0 ? (
          <EmptyState message={tab === "sessions" ? "Aucune séance." : "Aucun match."} />
        ) : (
          <>
            <ul className="divide-y divide-border">
              {query.data.rows.map((row) => (
                <li key={row.id}>
                  <button
                    type="button"
                    className="flex min-h-14 w-full items-center justify-between gap-2 py-2 text-left text-sm text-text hover:bg-surface-muted"
                    onClick={() => {
                      onClose();
                      navigate(`${tab === "sessions" ? "/seances" : "/matchs"}/${row.id}`);
                    }}
                  >
                    <span className="min-w-0 break-words">{row.label}</span>
                    <StatusBadge status={row.locked ? "session_locked" : "session_open"} />
                  </button>
                </li>
              ))}
            </ul>
            {query.data.more ? (
              <Button size="sm" variant="secondary" onClick={() => setLimit((value) => value + PAGE)}>
                Voir plus
              </Button>
            ) : null}
          </>
        )}
      </div>
    </Modal>
  );
}
