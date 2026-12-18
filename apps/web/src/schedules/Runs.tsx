import type { ScheduleRun } from "@whaleshark/protocol";
import { useEffect, useState } from "react";
import { Button } from "../ui/Button";
import { Revealed } from "../ui/Revealed";
import { agoText } from "../sessions/time";
import { useSessionReference, useSource } from "../sessions/data";
import { useMinuteClock } from "../sessions/SessionLists";
import { SessionLink, whole } from "./Links";
import { mergeRuns, type Row, type Schedules } from "./source";

export const outcomes = {
  starting: "Starting",
  started: "Started",
  sent: "Sent",
  "no-work": "No work",
  skipped: "Skipped",
  missed: "Missed",
  failed: "Failed",
  interrupted: "Interrupted",
};
export const when = (at: number) =>
  new Date(at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

const sessionEndings = {
  working: "Running",
  "needs-you": "Needs you",
  done: "Done",
  error: "Error",
  stopped: "Stopped",
} as const;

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

function RunOutcome({ run }: { run: ScheduleRun }) {
  const scope = useSource();
  const key = run.outcome === "started" && run.session ? whole(scope, run.session) : null;
  const { state } = useSessionReference(key);
  const session = key ? state?.sessions.find((candidate) => candidate.id === key) : undefined;
  const ending = session && session.state !== "idle" ? sessionEndings[session.state] : null;
  return <>{ending ?? outcomes[run.outcome]}</>;
}

export function Runs({
  store,
  row,
  name,
  manual,
}: {
  store: Schedules;
  row: Row;
  name: string | undefined;
  manual?: ScheduleRun;
}) {
  const [page, set] = useState<{ runs: ScheduleRun[]; cursor?: string }>({ runs: [] });
  const [request, load] = useState<{ row?: Row; before?: string }>({});
  const [error, fail] = useState("");
  const [busy, wait] = useState(true);
  const before = request.row === row ? request.before : undefined;
  useEffect(() => {
    const controller = new AbortController();
    wait(true);
    fail("");
    void store.runs(row, controller.signal, before).then(
      ({ runs, more }) => {
        if (controller.signal.aborted) return;
        const batch = runs.filter((r) => r.schedule === row.id);
        set((old) => ({
          runs: mergeRuns(before ? old.runs : [], batch),
          cursor: more ? runs.at(-1)?.id : undefined,
        }));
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
  }, [store, row, request, before, manual]);
  const runs = mergeRuns(manual ? [manual] : [], page.runs);
  return (
    <section
      aria-label="Run history"
      className="min-w-0 flex-[1_1_18rem] overflow-y-auto rounded-lg bg-surface p-2"
    >
      <h2 className="truncate px-2 py-1.5 font-medium">
        Runs
        {name ? (
          <span className="text-muted">
            {" "}
            · <Revealed text={name} />
          </span>
        ) : null}
      </h2>
      {runs.map((run) => (
        <div
          key={run.id}
          className={
            " rounded-md px-2 py-1.5 text-small wrap-anywhere hover:bg-hover " +
            (run.outcome === "no-work" ? "text-subtle" : "")
          }
        >
          <p>
            <RunTime at={run.startedAt} /> · {run.manual ? "Manual" : "Scheduled"} ·{" "}
            <RunOutcome run={run} />
          </p>
          {run.reason && (
            <p>
              <Revealed text={run.reason} controls />
            </p>
          )}
          {(run.checkMs !== undefined || run.checkExit !== undefined) && (
            <p className="text-muted">
              {[
                run.checkMs !== undefined && `Check took ${run.checkMs} ms`,
                run.checkExit !== undefined && `exit code ${run.checkExit}`,
              ]
                .filter(Boolean)
                .join(", ")}
            </p>
          )}
          {run.session && <SessionLink id={run.session} />}
          {run.output !== undefined && (
            <details>
              <summary>Output{run.outputCut ? " (shortened)" : ""}</summary>
              <pre className="font-code whitespace-pre-wrap">
                <Revealed text={run.output} controls />
              </pre>
            </details>
          )}
        </div>
      ))}
      {busy ? (
        <p role="status">Loading runs…</p>
      ) : error ? (
        <p role="alert">
          <Revealed text={error} controls />{" "}
          <Button onClick={() => load({ ...request })}>Retry</Button>
        </p>
      ) : !runs.length ? (
        <p className="px-2 py-1.5 text-small text-muted">No runs yet</p>
      ) : (
        page.cursor &&
        runs.length < 200 && (
          <Button onClick={() => load({ row, before: page.cursor })}>Show more</Button>
        )
      )}
    </section>
  );
}
