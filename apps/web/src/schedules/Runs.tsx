import type { ScheduleRun } from "@whaleshark/protocol";
import { useEffect, useId, useState } from "react";
import {
  agoText,
  displayTitle,
  listFamilies,
  openSession,
  runState,
  type Session,
  states,
  useMinuteClock,
  useSessionReference,
  useSource,
  useSourceState,
} from "../sessions";
import { RelocateFolder } from "../projects";
import { Button } from "../ui/Button";
import { cx } from "../ui/classes";
import { Revealed } from "../ui/Revealed";
import { SectionHeading } from "../ui/SectionHeading";
import { whole } from "./Links";
import { outcomes } from "./results";
import { mergeRuns, type Row, type Schedules } from "./source";

export const when = (at: number) =>
  new Date(at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

function RunTime({ at }: { at: number }) {
  const now = useMinuteClock();
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return <>Unknown time</>;
  return (
    <time dateTime={date.toISOString()} title={when(at)}>
      {agoText(at, now)}
    </time>
  );
}

const sentence = (text: string) => text.slice(0, 1).toUpperCase() + text.slice(1);

function outputLabel(output: string, cut?: boolean) {
  if (cut) return "Output (shortened)";
  // The 2 KiB preview can end up to three bytes early at a UTF-8 character boundary.
  return new TextEncoder().encode(output).length >= 2048 - 3 ? "Output (preview)" : "Output";
}

function scriptText({ checkMs, checkExit }: ScheduleRun) {
  return [
    checkMs !== undefined && `took ${checkMs} ms`,
    checkExit !== undefined && `exit code ${checkExit}`,
  ]
    .filter(Boolean)
    .join(", ");
}

/** How a run stands. The run of a session that still goes on tells how that session stands. */
function standing(run: ScheduleRun, sessions: readonly Session[], session?: Session): Standing {
  const [word, look] = outcomes[run.outcome];
  if (run.outcome !== "started" || !session) return [word, look];
  const state = runState(session, listFamilies(sessions)) ?? session.state;
  return state === "idle" ? [word, look] : [sessionWords[state], state];
}

type Standing = readonly [string, keyof typeof states];

const sessionWords = {
  "needs-you": "Needs you",
  working: "Working",
  done: "Done",
  stopped: "Stopped",
  error: "Failed",
} as const;

const wordColors: Partial<Record<keyof typeof states, string>> = {
  "needs-you": "text-appr-badge-fg",
  working: "text-working",
  error: "text-error",
};

function RunRow({ run }: { run: ScheduleRun }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const source = useSource();
  const key = run.session === null ? null : whole(source, run.session);
  const { state } = useSessionReference(key);
  const sessions = state?.sessions ?? [];
  const session = key ? sessions.find((candidate) => candidate.id === key) : undefined;
  const [word, look] = standing(run, sessions, session);
  const Icon = states[look][0];
  const color = wordColors[look] ?? "text-muted";
  const title = session && displayTitle(session.title);
  const script = scriptText(run);
  const origin = run.manual ? "Started by hand" : "Started on schedule";
  const expands = { "aria-expanded": open, "aria-controls": id };
  const toggle = () => setOpen(!open);
  return (
    <li>
      <div className="flex min-w-0 items-center gap-2 rounded-row pr-2 hover:bg-hover">
        <button
          type="button"
          {...(!session && expands)}
          title={origin}
          className="flex min-h-9 min-w-0 flex-1 items-center gap-2.5 rounded-row px-2.5 py-1.5 text-left outline-offset-[-2px]"
          onClick={session ? () => openSession(source, session) : toggle}
        >
          <Icon aria-hidden data-icon={look} className={cx("size-4 shrink-0", color)} />
          <span
            className={cx(
              "min-w-0 flex-1",
              open && !session ? "wrap-anywhere whitespace-pre-line" : "truncate",
            )}
          >
            <span className={color}>{word}</span>
            {(run.reason || title) && (
              <>
                {" · "}
                <Revealed text={run.reason ? sentence(run.reason) : title!} controls />
              </>
            )}
          </span>
        </button>
        {session && (script || run.output !== undefined) && (
          <Button size="small" variant="quiet" className="shrink-0" {...expands} onClick={toggle}>
            Details
          </Button>
        )}
        <span className="shrink-0 text-small text-muted">
          <RunTime at={run.startedAt} />
        </span>
      </div>
      <div
        id={id}
        hidden={!open}
        className={cx(open && "flex", "flex-col gap-1.5 pt-1 pr-2.5 pb-3 pl-9 text-small")}
      >
        <p className="text-muted">
          {word} · {origin} · {when(run.startedAt)}
        </p>
        {run.session && !session && <p className="text-muted">Its session is not available.</p>}
        {script && <p className="text-muted">Script {script}</p>}
        {run.output !== undefined && (
          <>
            <p className="text-muted">{outputLabel(run.output, run.outputCut)}</p>
            <pre className="max-h-80 overflow-auto rounded-row bg-fill px-3 py-2 font-code text-code whitespace-pre-wrap">
              <Revealed text={run.output} controls />
            </pre>
          </>
        )}
      </div>
    </li>
  );
}

export function Runs({
  project,
  store,
  row,
  offline,
  manual,
}: {
  project?: string;
  store: Schedules;
  row: Row;
  /** Shows the runs last read, and reads none. */
  offline: boolean;
  /** A run started by hand, shown before the history has it. */
  manual?: ScheduleRun;
}) {
  const known = store.knownRuns(row.id);
  const [page, set] = useState<{ runs: ScheduleRun[]; cursor?: string }>(() => ({
    runs: mergeRuns([], known?.runs ?? []),
    cursor: known?.more ? known.runs.at(-1)?.id : undefined,
  }));
  const [request, load] = useState<{ row?: Row; before?: string }>({});
  const [error, fail] = useState("");
  const [busy, wait] = useState(!offline);
  const before = request.row === row ? request.before : undefined;
  useEffect(() => {
    if (offline) return wait(false);
    const controller = new AbortController();
    wait(true);
    fail("");
    void store.runs(row, controller.signal, before).then(
      ({ runs, more }) => {
        if (controller.signal.aborted) return;
        const batch = runs.filter((r) => r.schedule === row.id);
        set((old) => {
          const overlaps =
            !before && more && batch.some((run) => old.runs.some((prior) => prior.id === run.id));
          return {
            runs: mergeRuns(before || overlaps ? old.runs : [], batch),
            cursor: overlaps ? old.cursor : more ? runs.at(-1)?.id : undefined,
          };
        });
        wait(false);
      },
      (error: unknown) => {
        const failure = error instanceof Error ? error : new Error(String(error));
        if (!controller.signal.aborted) {
          fail(failure.message);
          wait(false);
        }
      },
    );
    return () => controller.abort();
  }, [store, row, request, before, manual, offline]);
  const runs = mergeRuns(manual ? [manual] : [], page.runs);
  const source = useSource();
  const sessions = useSourceState()?.sessions ?? [];
  const tree = listFamilies(sessions);
  const shown = new Set(runs.flatMap((run) => (run.session ? [whole(source, run.session)] : [])));
  const missing = sessions.flatMap((session) => {
    if (session.automation !== row.id || shown.has(session.id)) return [];
    const state = runState(session, tree);
    return state ? [{ session, state }] : [];
  });
  const empty = !runs.length && !missing.length;
  return (
    <section aria-label="Runs" className="flex min-w-0 flex-col">
      <SectionHeading level={3}>Runs</SectionHeading>
      {!offline && project && runs.some((run) => run.reason === "its folder does not exist") && (
        <RelocateFolder key={project} project={project} />
      )}
      <ul className="flex flex-col">
        {missing.map(({ session, state }) => {
          const Icon = states[state][0];
          return (
            <li key={session.id}>
              <button
                type="button"
                className="flex min-h-9 w-full items-center gap-2.5 rounded-row px-2.5 py-1.5 text-left hover:bg-hover"
                onClick={() => openSession(source, session)}
              >
                <Icon aria-hidden className={cx("size-4 shrink-0", wordColors[state])} />
                <span className="truncate">
                  <span className={wordColors[state]}>{sessionWords[state]}</span>
                  {" · "}
                  <Revealed text={displayTitle(session.title)} controls />
                </span>
              </button>
            </li>
          );
        })}
        {runs.map((run) => (
          <RunRow key={run.id} run={run} />
        ))}
      </ul>
      {busy ? (
        empty && (
          <p role="status" className="px-2.5 py-1.5 text-small text-muted">
            Loading runs…
          </p>
        )
      ) : error ? (
        <div role="alert" className="flex flex-wrap items-center gap-2 px-2.5 py-1.5">
          <Revealed text={error} controls />
          <Button size="small" onClick={() => load({ ...request })}>
            Retry
          </Button>
        </div>
      ) : empty ? (
        <p className="px-2.5 py-1.5 text-small text-muted">
          {offline ? "The runs were not read." : "No runs yet"}
        </p>
      ) : (
        !offline &&
        page.cursor &&
        runs.length < 200 && (
          <Button
            size="small"
            variant="quiet"
            className="self-start"
            onClick={() => load({ row, before: page.cursor })}
          >
            Show more
          </Button>
        )
      )}
    </section>
  );
}
