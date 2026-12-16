import type { ProjectRemoval } from "@whaleshark/protocol";
import { useEffect, useRef, useState } from "react";
import { PathText } from "../git/PathText";
import { useSource, useSourceState } from "../sessions/data";
import type { Project, Session } from "../sessions/model";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { keptLine, removalLines, sameRemoval } from "./removal";

export const countsChangedText = "The counts changed. Review them before you remove the project.";

type Review =
  | { kind: "counting" }
  | { kind: "failed"; message: string }
  | { kind: "ready"; removal: ProjectRemoval; message?: string; pending?: boolean };

function sessionsKey(project: string, sessions: readonly Session[] | undefined) {
  return JSON.stringify(
    sessions
      ?.filter((session) => session.project === project)
      .map(({ id, state, archivedAt, worktree }) => [id, state, archivedAt, worktree?.state]) ?? [],
  );
}

export function RemoveProjectDialog({
  project,
  onClose,
}: {
  project: Pick<Project, "id" | "name" | "path">;
  onClose: () => void;
}) {
  const source = useSource();
  const state = useSourceState();
  const [review, setReview] = useState<Review>({ kind: "counting" });
  const [attempt, retry] = useState(0);
  const removing = useRef(false);
  const cancel = useRef<HTMLButtonElement>(null);
  const key = sessionsKey(project.id, state?.sessions);
  const gone = !!state && !state.projects.some((row) => row.id === project.id);

  useEffect(() => {
    let active = true;
    void source.projectRemoval(project.id).then((outcome) => {
      if (!active || removing.current) return;
      setReview((current) => {
        if (!outcome.ok) return { kind: "failed", message: outcome.failure.message };
        const changed = current.kind === "ready" && !sameRemoval(current.removal, outcome.value);
        return {
          kind: "ready",
          removal: outcome.value,
          ...(changed
            ? { message: countsChangedText }
            : current.kind === "ready" && current.message !== undefined
              ? { message: current.message }
              : {}),
        };
      });
    });
    return () => {
      active = false;
    };
  }, [source, project.id, key, attempt]);

  useEffect(() => {
    if (gone && !removing.current) onClose();
  }, [gone, onClose]);

  async function remove() {
    if (review.kind !== "ready" || review.pending) return;
    const shown = review.removal;
    removing.current = true;
    setReview({ kind: "ready", removal: shown, pending: true });
    const fresh = await source.projectRemoval(project.id);
    if (!fresh.ok || !sameRemoval(fresh.value, shown)) {
      removing.current = false;
      setReview(
        fresh.ok
          ? { kind: "ready", removal: fresh.value, message: countsChangedText }
          : { kind: "ready", removal: shown, message: fresh.failure.message },
      );
      return;
    }
    const outcome = await source.removeProject(project.id);
    removing.current = false;
    if (outcome.ok) return onClose();
    setReview({ kind: "ready", removal: shown, message: outcome.failure.message });
  }

  const removal = review.kind === "ready" ? review.removal : null;
  const pending = review.kind === "ready" && review.pending === true;
  const kept = removal && keptLine(removal);
  return (
    <Dialog
      title={`Remove "${project.name}"?`}
      size="large"
      open
      initialFocus={cancel}
      onOpenChange={(open) => {
        if (!open && !pending) onClose();
      }}
      footer={
        <>
          <Button ref={cancel} disabled={pending} onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="danger"
            disabled={!removal || pending}
            onClick={(event) => {
              if (event.detail <= 1) void remove();
            }}
          >
            {pending ? "Removing…" : "Remove project"}
          </Button>
        </>
      }
    >
      <p className="wrap-anywhere">
        The project folder on disk is not changed:{" "}
        <span className="font-code text-code">
          <PathText text={project.path} />
        </span>
      </p>
      {review.kind === "counting" && <p className="text-muted">Counting what it would remove…</p>}
      {removal && (
        <ul aria-label="What the removal stops and deletes" className="list-disc pl-5">
          {removalLines(removal).map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      )}
      {removal && kept && (
        <div className="flex flex-col gap-1">
          <p>{kept}</p>
          <ul className="flex flex-col gap-0.5 pl-5 font-code text-code wrap-anywhere">
            {removal.kept.listed.map(({ folder }) => (
              <li key={folder}>
                <PathText text={folder} />
              </li>
            ))}
          </ul>
          {removal.kept.count > removal.kept.listed.length && (
            <p className="text-muted">and {removal.kept.count - removal.kept.listed.length} more</p>
          )}
        </div>
      )}
      <div aria-live="polite" className="wrap-anywhere">
        {review.kind === "failed" ? (
          <p className="text-error">{review.message}</p>
        ) : review.kind === "ready" && review.message ? (
          <p className="text-error">{review.message}</p>
        ) : null}
      </div>
      {review.kind === "failed" && (
        <Button
          className="self-start"
          onClick={() => {
            setReview({ kind: "counting" });
            retry((n) => n + 1);
          }}
        >
          Try again
        </Button>
      )}
    </Dialog>
  );
}
