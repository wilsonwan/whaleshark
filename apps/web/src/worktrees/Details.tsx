import { useEffect, useState } from "react";
import { PathText } from "../git/PathText";
import { useSource, type WorktreeDetails } from "../sessions/data";
import type { Outcome } from "../sessions/project-actions";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";

const stateWords: Record<WorktreeDetails["state"], string> = {
  ready: "Ready",
  missing: "Missing",
  removed: "Removed",
};

function Fields({ details }: { details: WorktreeDetails }) {
  const { given, commit } = details.base;
  const base =
    given.kind === "current"
      ? "Current"
      : given.kind === "local"
        ? "Local · " + given.branch
        : "Remote · " +
          given.remote +
          "/" +
          given.branch +
          (given.fetch === false ? " (without fetching)" : " (fetch first)");
  const fields = [
    ["Folder", details.folder],
    ["Session folder", details.sessionFolder],
    ["Branch", details.branch],
    ["Base", base],
    ["Base commit", commit],
    ["State", stateWords[details.state]],
    ["Created", new Date(details.created).toLocaleString("en-GB")],
  ] as const;
  return (
    <dl className="flex flex-col gap-2 select-text">
      {fields.map(([label, value]) => (
        <div key={label}>
          <dt className="text-small text-muted">{label}</dt>
          <dd className="font-code text-code wrap-anywhere">
            <PathText text={value} />
          </dd>
        </div>
      ))}
    </dl>
  );
}
export function Details({
  id,
  close,
  focus,
}: {
  id: string;
  close: () => void;
  focus: () => HTMLElement | boolean;
}) {
  const source = useSource();
  const [attempt, retry] = useState(0);
  const [result, setResult] = useState<Outcome<WorktreeDetails>>();
  useEffect(() => {
    let active = true;
    void source.worktreeDetails(id).then((result) => {
      if (active) setResult(result);
    });
    return () => {
      active = false;
    };
  }, [source, id, attempt]);
  return (
    <Dialog
      title="Worktree details"
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
      finalFocus={focus}
    >
      {!result ? (
        <p role="status">Loading worktree details…</p>
      ) : result.ok ? (
        <Fields details={result.value} />
      ) : (
        <>
          <p role="alert">
            <PathText text={result.failure.message} />
          </p>
          <Button
            onClick={() => {
              setResult(undefined);
              retry((n) => n + 1);
            }}
          >
            Try again
          </Button>
        </>
      )}
    </Dialog>
  );
}
