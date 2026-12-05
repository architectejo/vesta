import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { useParams } from "react-router-dom";
import { getMatch, getSession, type Attendance, type EventCommon } from "../../../api/sport";
import { useActiveSupportSession } from "../../../auth/supportSession";
import { Banner, Button, EmptyState, Loader, StatusBadge, type StatusKey } from "../../../design-system";
import { RelockBanner } from "../RelockBanner";
import { UnlockBanner } from "../UnlockBanner";
import { formatDateLong, formatTime, useClubTimeZone } from "../sportTime";

/**
 * Pages de séance et de match vues par un Superuser en session de support
 * (CDC 4.7, 4.8, 4.18, 5.4). L'API ne lui ouvre que la lecture, le
 * déverrouillage et le re-verrouillage : aucune autre action n'est proposée,
 * et rien de médical (ni blessures, ni motifs d'absence ou d'indisponibilité).
 */

const STATUS_KEY: Record<Attendance["status"], StatusKey> = {
  present: "present",
  late_absent: "late",
  excused_absent: "excused",
  absent: "absent",
};

const PAGE = 10;

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="rounded-md border border-border p-3">
      <h2 className="mb-2 text-sm font-semibold text-text">{title}</h2>
      {children}
    </section>
  );
}

function ShortList<T>({ items, empty, render }: { items: T[]; empty: string; render: (item: T) => ReactNode }) {
  const [shown, setShown] = useState(PAGE);
  if (items.length === 0) return <EmptyState message={empty} />;
  return (
    <>
      <ul className="divide-y divide-border">{items.slice(0, shown).map(render)}</ul>
      {items.length > shown ? (
        <Button size="sm" variant="secondary" className="mt-2" onClick={() => setShown((value) => value + PAGE)}>
          Voir plus
        </Button>
      ) : null}
    </>
  );
}

function textRow(key: number, text: string) {
  return (
    <li key={key} className="break-words py-1.5 text-sm text-text">
      {text}
    </li>
  );
}

function Attendances({ attendances, timeZone }: { attendances: Attendance[]; timeZone: string | undefined }) {
  return (
    <Section title="Pointage">
      <ShortList
        items={attendances}
        empty="Aucun joueur pointé."
        render={(a) => (
          <li key={a.id} className="flex items-center gap-2 py-1.5">
            <span className="min-w-0 flex-1 break-words text-sm text-text">{a.player.name}</span>
            <span className="text-xs text-text-muted">{formatTime(a.arrived_at, timeZone)}</span>
            <StatusBadge status={STATUS_KEY[a.status]} />
          </li>
        )}
      />
    </Section>
  );
}

function useSupportEvent<T>(kind: "session" | "match", load: (id: number) => Promise<T>) {
  const id = Number(useParams().id);
  const support = useActiveSupportSession();
  const queryClient = useQueryClient();
  // Clé propre à la session de support : jamais de données d'un autre club.
  const queryKey = ["support", support?.id, kind, id];
  const query = useQuery({
    queryKey,
    queryFn: () => load(id),
    enabled: support !== null && Number.isFinite(id),
    refetchInterval: 15_000,
  });
  return {
    query,
    clubName: support?.clubName ?? "",
    refresh: () => void queryClient.invalidateQueries({ queryKey }),
  };
}

function Header({
  kind,
  title,
  context,
  event,
  onChanged,
}: {
  kind: "session" | "match";
  title: string;
  context: string;
  event: EventCommon;
  onChanged: () => void;
}) {
  return (
    <>
      <header className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h1 className="break-words text-xl font-semibold text-text">{title}</h1>
          <p className="break-words text-sm text-text-muted">{context}</p>
        </div>
        <StatusBadge status={event.is_locked ? "session_locked" : "session_open"} />
      </header>
      <UnlockBanner kind={kind} event={event} onUnlocked={onChanged} />
      <RelockBanner kind={kind} event={event} onRelocked={onChanged} />
      <Banner variant="info" role="note">
        Consultation de support, en lecture seule : vos seules actions sont « Déverrouiller » et « Re-verrouiller ». Les
        corrections se font par les responsables du club pendant le déverrouillage.
      </Banner>
    </>
  );
}

export function SupportSeancePage() {
  const { query, clubName, refresh } = useSupportEvent("session", getSession);
  const session = query.data;
  const timeZone = useClubTimeZone(session?.club_timezone ?? "");

  if (query.isLoading) return <Loader loading variant="page" />;
  if (!session) {
    return (
      <EmptyState
        variant="error"
        message="Impossible de charger la séance."
        actionLabel="Réessayer"
        onAction={() => void query.refetch()}
      />
    );
  }
  return (
    <div className="space-y-4">
      <Header
        kind="session"
        title={`Séance du ${formatDateLong(session.event_date)}`}
        context={[
          clubName,
          `Rassemblement ${session.gathering_time.slice(0, 5)}`,
          `Limite ${session.late_arrival_cutoff.slice(0, 5)}`,
          session.location,
        ]
          .filter(Boolean)
          .join(" · ")}
        event={session}
        onChanged={refresh}
      />
      <Attendances attendances={session.attendances} timeZone={timeZone} />
      {(["A", "B"] as const).map((team) => (
        <Section key={team} title={`Équipe ${team}`}>
          <ShortList
            items={team === "A" ? session.team_a : session.team_b}
            empty="Aucun joueur dans cette équipe."
            render={(entry) => textRow(entry.id, entry.player.name)}
          />
        </Section>
      ))}
    </div>
  );
}

export function SupportMatchPage() {
  const { query, clubName, refresh } = useSupportEvent("match", getMatch);
  const match = query.data;
  const timeZone = useClubTimeZone(match?.club_timezone ?? "");

  if (query.isLoading) return <Loader loading variant="page" />;
  if (!match) {
    return (
      <EmptyState
        variant="error"
        message="Impossible de charger le match."
        actionLabel="Réessayer"
        onAction={() => void query.refetch()}
      />
    );
  }
  return (
    <div className="space-y-4">
      <Header
        kind="match"
        title={`${clubName} – ${match.opponent}`}
        context={[formatDateLong(match.event_date), match.kickoff_time.slice(0, 5), match.location]
          .filter(Boolean)
          .join(" · ")}
        event={match}
        onChanged={refresh}
      />
      <Section title="Score">
        {match.sheet ? (
          <>
            <p className="text-xl font-semibold tabular-nums text-text">
              {match.sheet.score_home} – {match.sheet.score_away}
            </p>
            <ShortList
              items={match.sheet.goals}
              empty="Aucun buteur renseigné."
              render={(goal) =>
                textRow(
                  goal.id,
                  `${goal.minute != null ? `${goal.minute}' ` : ""}${goal.scorer?.name ?? "Buteur non renseigné"}${goal.assist ? ` (passe : ${goal.assist.name})` : ""}`,
                )
              }
            />
          </>
        ) : (
          <EmptyState message="Score non saisi." />
        )}
      </Section>
      <Section title="Composition">
        <ShortList
          items={[...match.starters, ...match.substitutes]}
          empty="Aucune composition."
          render={(entry) => textRow(entry.id, `n° ${entry.jersey_number} · ${entry.player.name} · ${entry.role_label}`)}
        />
      </Section>
      <Attendances attendances={match.attendances} timeZone={timeZone} />
    </div>
  );
}
