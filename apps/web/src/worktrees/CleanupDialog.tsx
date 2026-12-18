import { useEffect, useRef, useState } from "react";
import { PathText } from "../git/PathText";
import { useConnection, useSource, type CleanupPlan, type CleanupResult } from "../sessions/data";
import { appFailures, type Failure } from "../sessions/project-actions";
import { closeCleanup, focusAfterClose, useOverlays } from "../shell/overlays";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { connected, useCleanupMachine, type CleanupTarget } from "./cleanup";
import { CleanupReport, type Choice } from "./CleanupReport";

type Review =
  | { kind: "checking" }
  | { kind: "failed"; failure: Failure; uncertain?: boolean }
  | {
      kind: "review" | "removing" | "done";
      plan: CleanupPlan;
      choices: ReadonlyMap<string, Choice>;
      results?: ReadonlyMap<string, CleanupResult>;
    };

export function CleanupOverlay() {
  const { cleanup } = useOverlays();
  return cleanup && <CleanupDialog target={cleanup} close={closeCleanup} focus={focusAfterClose} />;
}

export function CleanupDialog({
  target,
  close,
  focus,
}: {
  target: CleanupTarget;
  close: () => void;
  focus: () => HTMLElement | boolean;
}) {
  const source = useSource();
  const connection = useConnection();
  const [attempt, setAttempt] = useState(target);
  const [review, setReview] = useState<Review>({ kind: "checking" });
  const cancel = useRef<HTMLButtonElement>(null);
  const submitted = useRef(false);
  const machine = useCleanupMachine(attempt.connection);
  const here = source === attempt.source && connection === attempt.connection;
  const sameMachine =
    source === target.source &&
    (target.connection.source === "server"
      ? connection.source === "server" &&
        connection.state.machine === target.connection.state.machine
      : connection.source === "sample");
  const removing = review.kind === "removing";
  if (!here && review.kind !== "failed")
    setReview({
      kind: "failed",
      failure: { message: appFailures.connection_lost },
      uncertain: removing,
    });

  const checking = review.kind === "checking";
  useEffect(() => {
    if (!checking || !here || source.getConnection() !== attempt.connection) return;
    const controller = new AbortController();
    void source.cleanupPlan(controller.signal).then((reply) => {
      if (controller.signal.aborted || source.getConnection() !== attempt.connection) return;
      if (!reply.ok) setReview({ kind: "failed", failure: reply.failure });
      else
        setReview({
          kind: "review",
          plan: reply.value,
          choices: new Map(reply.value.proposed.map(({ session }) => [session, "remove"])),
        });
    });
    return () => controller.abort();
  }, [attempt, checking, here, source]);

  const report = review.kind === "checking" || review.kind === "failed" ? null : review;
  const selected = [...(report?.choices ?? [])].filter(([, choice]) => choice !== "keep");
  const empty = report?.plan.proposed.length === 0;
  const unsupported = review.kind === "failed" && review.failure.code === "unknown_method";
  const retry =
    (review.kind === "done" || review.kind === "failed") &&
    !unsupported &&
    sameMachine &&
    connected(connection);

  async function remove() {
    if (
      review.kind !== "review" ||
      !selected.length ||
      submitted.current ||
      !here ||
      source.getConnection() !== connection
    )
      return;
    submitted.current = true;
    const pending = { ...review, kind: "removing" } as const;
    setReview(pending);
    const outcome = await source.cleanUp({
      plan: review.plan.plan,
      remove: selected.map(([id]) => id),
      deleteBranches: selected.flatMap(([id, choice]) => (choice === "delete" ? [id] : [])),
    });
    if (source.getConnection() !== connection) return;
    const next: Review = outcome.ok
      ? {
          ...review,
          kind: "done",
          results: new Map(outcome.value.results.map((item) => [item.session, item])),
        }
      : { kind: "failed", failure: outcome.failure, uncertain: !outcome.failure.code };
    setReview((current) => (current === pending ? next : current));
  }

  return (
    <Dialog
      title="Clean up worktrees"
      open
      size="large"
      initialFocus={cancel}
      finalFocus={focus}
      onOpenChange={(open) => {
        if (!open && !removing) close();
      }}
      footer={
        <>
          <Button ref={cancel} disabled={removing} onClick={close}>
            {review.kind === "checking" || (review.kind === "review" && !empty) || removing
              ? "Cancel"
              : "Close"}
          </Button>
          {review.kind === "review" && !empty && (
            <Button variant="primary" disabled={!selected.length} onClick={() => void remove()}>
              Remove {selected.length} {selected.length === 1 ? "worktree" : "worktrees"}
            </Button>
          )}
          {retry && (
            <Button
              onClick={() => {
                if (source.getConnection() !== connection) return;
                submitted.current = false;
                setReview({ kind: "checking" });
                setAttempt({ source, connection });
                cancel.current?.focus();
              }}
            >
              Make the plan again
            </Button>
          )}
        </>
      }
    >
      <p className="wrap-anywhere">
        Connection · <PathText text={machine} />
      </p>
      {review.kind === "checking" && <p role="status">Checking worktrees…</p>}
      {review.kind === "failed" && (
        <div role="alert" className="wrap-anywhere">
          <PathText text={review.failure.message} />
          {unsupported && <p>This server does not support worktree cleanup.</p>}
          {review.uncertain && <p>The outcome is unknown. Some worktrees may have been removed.</p>}
        </div>
      )}
      {report && (
        <CleanupReport
          plan={report.plan}
          choices={report.choices}
          removing={removing}
          results={report.results}
          change={(id, choice) => {
            if (report.kind === "review")
              setReview({ ...report, choices: new Map(report.choices).set(id, choice) });
          }}
        />
      )}
    </Dialog>
  );
}
