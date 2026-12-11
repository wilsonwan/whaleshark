import { GitCommitHorizontal } from "lucide-react";
import { useEffect, useRef, type KeyboardEvent } from "react";
import { ActionButton } from "./ActionButton";
import { focusPendingRequest, registerFocusTarget } from "./focus";
import { commitAvailability, type Moment } from "./model";
import type { GitRepository } from "./source";
import type { GitSnapshot, GitStore } from "./store";

export function CommitBox({
  store,
  snapshot,
  repository,
  moment,
}: {
  store: GitStore;
  snapshot: GitSnapshot;
  repository: GitRepository;
  moment: Moment;
}) {
  const field = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const stop = registerFocusTarget("commit", () => field.current);
    focusPendingRequest();
    return stop;
  }, []);
  const availability = commitAvailability(repository, snapshot.message, moment);
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key !== "Enter" || !event.ctrlKey || event.shiftKey || event.altKey) return;
    // While an input method composes text, Enter belongs to it.
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    event.preventDefault();
    void store.commit();
  };
  return (
    <div className="flex flex-col gap-1.5 px-3 py-2">
      <textarea
        ref={field}
        aria-label="Commit message"
        placeholder="Commit message"
        rows={3}
        value={snapshot.message}
        onChange={(event) => store.setMessage(event.target.value)}
        onKeyDown={onKeyDown}
        className="max-h-48 min-h-16 w-full min-w-0 resize-y rounded-md border border-line bg-elevated px-2 py-1.5 text-small text-primary transition-colors outline-none placeholder:text-subtle focus:border-line-strong"
      />
      <div className="flex items-center gap-2">
        <ActionButton
          label="Commit"
          tooltip="Commit the staged files"
          icon={<GitCommitHorizontal />}
          variant="primary"
          availability={availability}
          busy={snapshot.running === "commit"}
          onClick={() => void store.commit()}
        />
      </div>
      <div aria-live="polite">
        {snapshot.commitFailure ? (
          <p key={snapshot.commitFailure.id} className="text-small text-error">
            {snapshot.commitFailure.text}
          </p>
        ) : null}
      </div>
    </div>
  );
}
