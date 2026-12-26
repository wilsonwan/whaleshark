import type { ProjectRemoval } from "@whaleshark/protocol";
import { useEffect, useRef, useState } from "react";
import { PathText } from "../git";
import { useSource, useSourceState, type Project, type Session } from "../sessions";
import { Button } from "../ui/Button";
import { keptLine, removalLines, sameRemoval } from "./removal";

export const countsChangedText = "The counts changed. Review them before you remove the folder.";

export type Review =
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

/**
  What removing a project from the source's computer does, and the removal itself. `onGone` is called
  when the project goes away in another way.
*/
export function useRemoval(project: Pick<Project, "id">, onGone?: () => void) {
  const source = useSource();
  const state = useSourceState();
  const [review, setReview] = useState<Review>({ kind: "counting" });
  const [attempt, retry] = useState(0);
  const removing = useRef(false);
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
    if (gone && !removing.current) onGone?.();
  }, [gone, onGone]);

  /** Removes the project if that still does what was shown, and tells whether it did. */
  async function remove(): Promise<boolean> {
    if (review.kind !== "ready" || review.pending) return false;
    const shown = review.removal;
    removing.current = true;
    setReview({ kind: "ready", removal: shown, pending: true });
    const fresh = await source.projectRemoval(project.id);
    if (key !== sessionsKey(project.id, source.getState()?.sessions)) {
      removing.current = false;
      retry((n) => n + 1);
      return false;
    }
    if (!fresh.ok || !sameRemoval(fresh.value, shown)) {
      removing.current = false;
      setReview(
        fresh.ok
          ? { kind: "ready", removal: fresh.value, message: countsChangedText }
          : { kind: "ready", removal: shown, message: fresh.failure.message },
      );
      return false;
    }
    const outcome = await source.removeProject(project.id, shown.sessions);
    removing.current = false;
    if (outcome.ok) return true;
    setReview({ kind: "ready", removal: shown, message: outcome.failure.message });
    return false;
  }

  return {
    review,
    remove,
    retry: () => {
      setReview({ kind: "counting" });
      retry((n) => n + 1);
    },
  };
}

/** What a removal does on one computer. */
export function RemovalReview({ review, retry }: { review: Review; retry: () => void }) {
  const removal = review.kind === "ready" ? review.removal : null;
  const kept = removal && keptLine(removal);
  return (
    <>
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
        <Button className="self-start" onClick={retry}>
          Try again
        </Button>
      )}
    </>
  );
}
