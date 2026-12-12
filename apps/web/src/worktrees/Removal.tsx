import { useEffect, useRef, useState } from "react";
import { PathText } from "../git/PathText";
import { plainText } from "../git/paths";
import { agentRunning } from "../sessions/current";
import { useSource, type WorktreeCheck } from "../sessions/data";
import type { Session } from "../sessions/model";
import { Button } from "../ui/Button";
import { Checkbox } from "../ui/Checkbox";
import { Dialog } from "../ui/Dialog";

const fileGroups = [
  ["changed", "Changed files"],
  ["untracked", "Untracked files"],
  ["ignoredChanged", "Changed ignored files"],
] as const;

function differentHead({ head, branch }: WorktreeCheck) {
  return head !== null && head !== branch.tip;
}

function changes(check: WorktreeCheck) {
  return fileGroups.some(([field]) => check[field].count > 0);
}

function losesWork(check: WorktreeCheck, deleting: boolean) {
  return (
    changes(check) ||
    (check.unpushed.count > 0 &&
      (deleting || check.branch.delete || !check.branch.tip || differentHead(check)))
  );
}

function Report({ check }: { check: WorktreeCheck }) {
  const { present, unpushed, branch, head, operation, locked, submodules } = check;
  return (
    <ul className="flex flex-col gap-3 wrap-anywhere [&_h3]:font-semibold">
      <li>
        <h3>Worktree</h3>
        {present ? (
          <>
            <p>
              Removal takes the whole worktree. Only ignored files on the project's copy list are
              compared. Other ignored files, even nested ignored repositories, can be lost without
              being listed.
            </p>
            {!changes(check) && !unpushed.count && <p>No changes reported</p>}
          </>
        ) : (
          <p>
            The server cannot identify its linked worktree. It will clear its record if present and
            leave any files at that path.
          </p>
        )}
      </li>
      {fileGroups.map(([field, name]) => {
        const { count, paths } = check[field];
        if (!count) return null;
        return (
          <li key={field}>
            <h3>
              {name} ({count})
            </h3>
            <p>Relative to the worktree root</p>
            <ul className="font-code text-code">
              {paths.map((path, i) => (
                <li key={i}>
                  <PathText text={path} />
                </li>
              ))}
            </ul>
            {count > paths.length && <p>{count - paths.length} more</p>}
          </li>
        );
      })}
      <li>
        <h3>Unpushed commits ({unpushed.more ? "more than 1,000" : unpushed.count})</h3>
        <p>
          Commits on the recorded branch or HEAD that are on no other local or remote-tracking
          branch.
        </p>
        <ul>
          {unpushed.commits.map(({ id, subject }) => (
            <li key={id}>
              <code>{id}</code> <PathText text={subject} />
            </li>
          ))}
        </ul>
      </li>
      <li>
        <h3>
          Branch <PathText text={branch.name} />
        </h3>
        <p>
          {!branch.tip
            ? "The recorded branch is gone."
            : branch.delete
              ? "The server plans to delete this branch."
              : "The server plans to keep this branch."}
        </p>
        {branch.tip && <p>A branch in use elsewhere stays.</p>}
        {differentHead(check) && (
          <>
            <p>
              HEAD <code>{head}</code>
            </p>
            <p>
              Branch tip <code>{branch.tip ?? "gone"}</code>
            </p>
            <p>Keeping the branch may not preserve the worktree's current commit.</p>
          </>
        )}
      </li>
      {(operation || locked || submodules) && (
        <li>
          <h3>Removal blocked</h3>
          {operation && <p>Git is running a {operation}.</p>}
          {locked && (
            <p>
              The worktree is locked. <PathText text={locked.reason} />
            </p>
          )}
          {submodules && <p>Git has submodules here.</p>}
        </li>
      )}
    </ul>
  );
}

type Review =
  | { kind: "checking" }
  | { kind: "failed"; message: string }
  | {
      kind: "report";
      check: WorktreeCheck;
      deleting: boolean;
      message?: string;
      pending?: boolean;
    };

export function Removal({
  session,
  busy,
  close,
  focus,
}: {
  session: Session;
  busy: boolean;
  close: (folderLeft?: boolean) => void;
  focus: () => HTMLElement | boolean;
}) {
  const source = useSource();
  const [attempt, retry] = useState(0);
  const [review, setReview] = useState<Review>({ kind: "checking" });
  const cancel = useRef<HTMLButtonElement>(null);
  const id = session.id;
  const working = agentRunning(session);
  const check = review.kind === "report" ? review.check : null;
  const pending = review.kind === "report" && review.pending;
  const removed = session.worktree?.state === "removed";
  const blocked = check && (check.operation || check.locked || check.submodules);
  const deletable = !!check?.branch.tip && check.unpushed.count > 0;
  const deleting = deletable && review.kind === "report" && review.deleting;
  const disabled = !check || !!blocked || pending || busy || working || removed;

  useEffect(() => {
    let active = true;
    void source.checkWorktree(id).then((result) => {
      if (!active) return;
      setReview(
        result.ok
          ? { kind: "report", check: result.value, deleting: false }
          : { kind: "failed", message: result.failure.message },
      );
    });
    return () => {
      active = false;
    };
  }, [source, id, attempt]);

  useEffect(() => {
    if (removed && !pending) close();
  }, [removed, pending, close]);

  async function remove() {
    if (disabled || review.kind !== "report") return;
    setReview({ ...review, pending: true, message: undefined });
    const outcome = await source.removeWorktree(id, review.check.fingerprint, deleting);
    if (!outcome.ok) {
      const { code, message } = outcome.failure;
      setReview(code === "invalid_params" ? { kind: "failed", message } : { ...review, message });
    } else if (!outcome.value.removed) {
      setReview({
        kind: "report",
        check: outcome.value.check,
        deleting: false,
        message: "The worktree changed since the check. Review it again.",
      });
    } else close(outcome.value.folderLeft);
  }
  return (
    <Dialog
      title="Remove worktree"
      size="large"
      open
      initialFocus={cancel}
      finalFocus={focus}
      onOpenChange={(open) => {
        if (!open && !pending) close();
      }}
      footer={
        <>
          <Button ref={cancel} disabled={pending} onClick={() => close()}>
            Cancel
          </Button>
          <Button
            variant="primary"
            disabled={disabled}
            onClick={(event) => {
              if (event.detail <= 1) void remove();
            }}
          >
            {check && losesWork(check, deleting)
              ? "Remove and lose these changes"
              : "Remove worktree"}
          </Button>
        </>
      }
    >
      <p className="wrap-anywhere">
        <PathText text={session.title || "New session"} /> ·{" "}
        <PathText text={session.worktree!.branch} />
      </p>
      <div aria-live="polite" className="wrap-anywhere">
        {working && <p>The session is working</p>}
        {pending
          ? "Removing the worktree…"
          : review.kind === "checking"
            ? "Checking the worktree…"
            : review.message && <PathText text={review.message} />}
      </div>
      {check && (
        <>
          <p>
            Removal closes this session's agent and terminals. They can close even if a further
            check stops removal.
          </p>
          <Report check={check} />
          {deletable && review.kind === "report" && (
            <Checkbox
              checked={deleting}
              disabled={pending}
              onCheckedChange={(deleting) => setReview({ ...review, deleting })}
              label={
                <>
                  Also delete the branch <PathText text={check.branch.name} />
                </>
              }
              aria-label={"Also delete the branch " + plainText(check.branch.name)}
              description="Deleting it can lose unpushed commits."
            />
          )}
        </>
      )}
      {(blocked || review.kind === "failed") && (
        <Button
          onClick={() => {
            setReview({ kind: "checking" });
            retry((n) => n + 1);
          }}
        >
          Try again
        </Button>
      )}
    </Dialog>
  );
}
