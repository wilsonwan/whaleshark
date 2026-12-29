import { CalendarClock } from "lucide-react";
import { useMemo, useState, type MouseEvent } from "react";
import { TooOld } from "../connection";
import { showView } from "../history";
import {
  AutomationRow,
  MissingRuns,
  updateAdvice,
  useLastRuns,
  type Detail,
  type Schedules,
} from "../schedules";
import { displayTitle, type MissionDetail } from "../sessions";
import { Button } from "../ui/Button";
import { moveAmongRows } from "../ui/ListDetail";
import type { ScheduledItem } from "./project-schedules";
import { useScheduled } from "./scheduled-reader";
import type { useSessionsOf } from "./use";

type Sessions = ReturnType<typeof useSessionsOf>;

/** The title of what an automation writes in. Undefined for the chat with the coordinator. */
function threadOf(
  target: Detail["target"],
  { mission, parts }: MissionDetail,
  sessions: Sessions,
): string | undefined {
  if (target.kind === "new") return "New session";
  if (target.session === mission.session) return undefined;
  const title = parts.find(({ session }) => session === target.session)?.title;
  const session = sessions.get(target.session);
  return title || (session ? displayTitle(session.title) : "Another session");
}

/** The regular work of a project: when it runs next, and how it went last. */
export function Scheduled({
  detail,
  sessions,
  write,
}: {
  detail: MissionDetail;
  sessions: Sessions;
  /** Begins a message to the coordinator, while it can get one. */
  write: ((text: string) => void) | undefined;
}) {
  const { scheduled, store, retry } = useScheduled(detail, sessions);
  const { items, state, hasFailed } = scheduled;
  if (state === "old") return <TooOld className="text-small">{updateAdvice}</TooOld>;
  if (state === "reading" || state === "offline" || !store)
    return (
      <p className="text-small text-muted">{state === "reading" ? "Loading…" : "Disconnected."}</p>
    );
  function tryAgain({ currentTarget }: MouseEvent<HTMLElement>) {
    currentTarget.closest<HTMLElement>('[role="tabpanel"]')?.focus();
    retry();
  }
  return (
    <>
      {items.length > 0 && <List {...{ store, items, detail, sessions }} />}
      {hasFailed ? (
        <div role="alert" className="flex flex-wrap items-center gap-2 text-small">
          Some automations could not be read.
          <Button size="small" onClick={tryAgain}>
            Try again
          </Button>
        </div>
      ) : (
        !items.length && <Empty isArchived={detail.mission.archivedAt !== null} write={write} />
      )}
    </>
  );
}

function Empty({
  isArchived,
  write,
}: {
  isArchived: boolean;
  write: ((text: string) => void) | undefined;
}) {
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-3 text-center text-small text-muted">
      <CalendarClock aria-hidden className="size-6 text-subtle" strokeWidth={1.75} />
      <p className="max-w-[17rem]">
        {isArchived
          ? "Nothing was scheduled in this project."
          : "Ask the coordinator for work that comes back regularly, such as a check of the dependencies each Monday."}
      </p>
      {write && (
        <Button size="small" variant="quiet" onClick={() => write("Do this on a schedule: ")}>
          Ask for scheduled work
        </Button>
      )}
    </div>
  );
}

/** The automation opened last in each project, by the ids of its computer and of the project. */
const lastOpened = new Map<string, string>();

function List({
  store,
  items,
  detail,
  sessions,
}: {
  store: Schedules;
  items: readonly ScheduledItem[];
  detail: MissionDetail;
  sessions: Sessions;
}) {
  const { machine } = sessions;
  const project = `${machine}/${detail.mission.id}`;
  const [used, use] = useState(() => lastOpened.get(project));
  const rows = useMemo(() => items.map(({ row }) => row), [items]);
  const { latest, current, earlier } = useLastRuns(rows);
  const tabStop = rows.some(({ id }) => id === used) ? used : rows[0]?.id;
  function open(id: string) {
    lastOpened.set(project, id);
    showView({ kind: "schedules", machine, id });
  }
  return (
    <>
      <MissingRuns store={store} rows={rows} latest={latest} />
      <ul
        aria-label="Scheduled work"
        className="-mx-2.5 flex min-w-0 flex-col"
        onKeyDown={moveAmongRows}
      >
        {items.map(({ row, value }) => (
          <li key={row.id} className="min-w-0">
            <AutomationRow
              row={row}
              value={value}
              thread={threadOf(value.target, detail, sessions)}
              latest={latest.get(row.id)}
              currentRun={current.get(row.id)}
              earlier={earlier.get(row.id)}
              tabbable={row.id === tabStop}
              current={row.id === used}
              onUse={() => use(row.id)}
              onOpen={() => open(row.id)}
            />
          </li>
        ))}
      </ul>
    </>
  );
}
