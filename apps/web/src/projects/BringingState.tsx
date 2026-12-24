import { PathText } from "../git";
import { useGitHubSignIn } from "../github";
import { useClones, useSource } from "../sessions";
import { Button } from "../ui/Button";
import { type Bringing, bringAgain, isBroughtBy, stopBringing } from "./bringing";
import { CloneProgress } from "./CloneProgress";

/** A project on its way to a computer: how far it is, or why it stopped. */
export function BringingState({ entry, isReady }: { entry: Bringing; isReady: boolean }) {
  const source = useSource();
  const { clones, dismissed } = useClones();
  const signIn = useGitHubSignIn();
  const { failure } = entry;
  const clone = clones.find((job) => job.state === "running" && isBroughtBy(entry, job));
  const dismiss = () => {
    for (const job of clones)
      if (job.state === "failed" && !dismissed.has(job.id) && isBroughtBy(entry, job))
        source.dismissClone(job.id);
  };
  const again = () => {
    dismiss();
    bringAgain(entry);
  };
  const stop = () => {
    dismiss();
    if (clone?.state === "running") void source.cancelClone(clone.id);
    stopBringing(entry);
  };
  if (failure)
    return (
      <div className="flex min-w-0 flex-1 flex-wrap items-center justify-end gap-x-3 gap-y-1.5">
        <p role="alert" className="min-w-40 flex-1 text-small text-error wrap-anywhere">
          <PathText text={failure.message} />
        </p>
        <div className="flex gap-1.5">
          {failure.code === "authentication_failed" && isReady && signIn && (
            <Button size="small" variant="primary" onClick={() => signIn(again)}>
              Sign in to GitHub
            </Button>
          )}
          <Button size="small" onClick={again}>
            Try again
          </Button>
          <Button size="small" onClick={stop}>
            Dismiss
          </Button>
        </div>
      </div>
    );
  return (
    <div className="flex min-w-0 flex-1 items-center justify-end gap-3 text-small">
      {isReady && clone?.state === "running" ? (
        <div className="min-w-0 flex-1">
          <CloneProgress job={clone} />
        </div>
      ) : (
        <span role="status" className="text-muted">
          {isReady ? "Looking for it…" : "When it is back"}
        </span>
      )}
      <Button size="small" onClick={stop}>
        Cancel
      </Button>
    </div>
  );
}
