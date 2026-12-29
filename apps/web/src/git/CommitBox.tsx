import { matchesShortcut } from "../commands";
import { ChevronDown, Clock, GitBranch, WandSparkles } from "lucide-react";
import { useEffect, useRef, type KeyboardEvent, type ReactNode } from "react";
import { Button } from "../ui/Button";
import { cx, fieldLook } from "../ui/classes";
import { IconButton } from "../ui/IconButton";
import { Menu, MenuItem } from "../ui/Menu";
import { ActionButton } from "./ActionButton";
import { showPublish } from "./commands";
import { focusPendingRequest, focusTarget, registerFocusTarget } from "./focus";
import {
  bulkStageAvailability,
  commitAvailability,
  commitsToPush,
  leftOutPaths,
  newBranchAvailability,
  nothingToCommit,
  pushAvailability,
  refusalOf,
  resolveFirst,
  writeAvailability,
  type Availability,
  type Moment,
} from "./model";
import { nextStep, offersPublish, onMainBranch, type NextStep } from "./next-step";
import { plainText } from "./paths";
import { PullRequestLine } from "./PullRequestLine";
import type { GitRepository } from "./source";
import type { GitSnapshot, GitStore, WriteAction } from "./store";

interface CommitBoxProps {
  store: GitStore;
  snapshot: GitSnapshot;
  repository: GitRepository;
  moment: Moment;
}

const doing: Partial<Record<WriteAction, string>> = {
  commit: "Committing…",
  push: "Pushing…",
  publish: "Opening the PR…",
  branch: "Starting a branch…",
  commitOnBranch: "Starting a branch…",
};

function MessageField({ store, snapshot }: Pick<CommitBoxProps, "store" | "snapshot">) {
  const field = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const stop = registerFocusTarget("commit", () => field.current);
    focusPendingRequest();
    return stop;
  }, []);
  const { writing, writes, replaced } = snapshot;
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.defaultPrevented || !matchesShortcut(event, "Ctrl+Enter")) return;
    // While an input method composes text, Enter belongs to it.
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    event.preventDefault();
    void store.commit();
  };
  return (
    <>
      <div className="relative">
        <textarea
          ref={field}
          aria-label="Commit message"
          placeholder={writing ? "Writing the commit message…" : "Commit message"}
          rows={2}
          value={snapshot.message}
          onChange={(event) => store.setMessage(event.target.value)}
          onKeyDown={onKeyDown}
          className={cx(
            fieldLook,
            "field-sizing-content max-h-48 min-h-14 w-full min-w-0 resize-y px-3 py-2 text-small",
            writes && "pr-10",
          )}
        />
        {writes ? (
          <div className="absolute top-1.5 right-1.5">
            <IconButton
              label="Write the message again"
              icon={writing ? <Clock data-pending /> : <WandSparkles />}
              aria-busy={writing || undefined}
              disabled={writing}
              focusableWhenDisabled
              onClick={() => void store.writeMessage()}
            />
          </div>
        ) : null}
      </div>
      {replaced === null ? null : (
        <p role="status" className="flex items-center gap-1 text-small text-muted">
          Your text was replaced
          <Button size="small" variant="quiet" onClick={store.undoWritten}>
            Undo
          </Button>
        </p>
      )}
    </>
  );
}

const act: Record<NextStep, (store: GitStore) => void> = {
  commit: (store) => void store.commit(),
  "commit-and-push": (store) => void store.commitAndPush(),
  push: (store) => void store.push(true),
  publish: showPublish,
};

function stepLabel(step: NextStep, repository: GitRepository, main: boolean) {
  const { staged, unstaged, untracked } = repository.counts;
  const files =
    staged > 0 && unstaged + untracked > 0
      ? ` ${staged} staged ${staged === 1 ? "file" : "files"}`
      : "";
  const commits = commitsToPush(repository) ?? 0;
  const to = main ? ` to ${plainText(repository.branch ?? "")}` : "";
  return {
    commit: `Commit${files}`,
    "commit-and-push": `Commit${files} and push${to}`,
    push: `Push ${commits} ${commits === 1 ? "commit" : "commits"}${to}`,
    publish: "Open a PR",
  }[step];
}

function OtherWays({
  store,
  repository,
  step,
  publishes,
  commit,
  newBranch,
}: Pick<CommitBoxProps, "store" | "repository"> & {
  step: NextStep;
  publishes: boolean;
  commit: Availability;
  newBranch: Availability;
}) {
  const choosing = useRef(false);
  return (
    <Menu
      finalFocus={() => {
        const files = choosing.current ? focusTarget("files") : null;
        choosing.current = false;
        return files ?? true;
      }}
      trigger={<IconButton label="Other ways to commit" variant="filled" icon={<ChevronDown />} />}
    >
      {step === "commit" ? null : (
        <MenuItem refusal={refusalOf(commit)} hint="Ctrl+Enter" onClick={() => void store.commit()}>
          Commit only
        </MenuItem>
      )}
      <MenuItem
        icon={<GitBranch />}
        refusal={refusalOf(newBranch)}
        onClick={() => void store.commitOnNewBranch()}
      >
        Commit on a new branch
      </MenuItem>
      {publishes ? (
        <MenuItem refusal={refusalOf(commit)} onClick={() => void store.publishNow()}>
          Commit, push and open a PR
        </MenuItem>
      ) : null}
      {repository.counts.staged > 0 ? (
        <MenuItem
          refusal={repository.counts.conflicted > 0 ? resolveFirst : undefined}
          onClick={() => void store.unstageAll()}
        >
          Commit all files
        </MenuItem>
      ) : (
        <MenuItem
          onClick={() => {
            choosing.current = true;
          }}
        >
          Choose files
        </MenuItem>
      )}
    </Menu>
  );
}

function LeftOut({ store, repository, moment }: Omit<CommitBoxProps, "snapshot">) {
  const [first, ...rest] = leftOutPaths(repository);
  if (first === undefined || repository.counts.staged > 0) return null;
  const more = rest.length ? ` and ${rest.length} more are` : " is";
  return (
    <p className="flex items-center gap-1 text-small text-appr-badge-fg">
      <span className="min-w-0 truncate" title={plainText(first)}>
        {plainText(first)}
      </span>
      <span className="shrink-0">{more} left out</span>
      <Button
        size="small"
        variant="quiet"
        disabled={!bulkStageAvailability(repository, moment).enabled}
        focusableWhenDisabled
        onClick={() => void store.includeLeftOut()}
      >
        Include
      </Button>
    </p>
  );
}

const Failure = ({ children }: { children: ReactNode }) => (
  <p className="text-small whitespace-pre-wrap wrap-anywhere text-error">{children}</p>
);

/** What to do with the changes: the next step as one button, and the other ways beside it. */
export function CommitBox({ store, snapshot, repository, moment }: CommitBoxProps) {
  const { running, reading, commitFailure, publishFailure, form } = snapshot;
  const dirty = !nothingToCommit(repository);
  const primary = moment.connected && snapshot.stop?.primary;
  const step = primary ? "push" : nextStep(repository, snapshot, snapshot.differs);
  const main = onMainBranch(repository, reading);
  const commit = commitAvailability(repository, snapshot.message, moment);
  const availability = dirty
    ? commit
    : step === "publish"
      ? writeAvailability(moment)
      : pushAvailability(repository, moment, store.offersGitHub(repository));
  const busy = running === null ? undefined : doing[running];
  const failure = commitFailure ?? (form ? null : publishFailure);
  const link = reading?.pullRequest;
  return (
    <div className="flex flex-col gap-1.5 px-3 py-2">
      {dirty ? <MessageField store={store} snapshot={snapshot} /> : null}
      {step ? (
        <div className="flex flex-wrap items-center gap-1.5" aria-live="polite">
          <ActionButton
            label={busy ?? stepLabel(step, repository, main)}
            tooltip={stepLabel(step, repository, main)}
            variant="primary"
            availability={availability}
            busy={!!busy}
            stop={primary ? snapshot.stop?.press : null}
            onClick={() => act[step](store)}
          />
          {dirty ? (
            <OtherWays
              store={store}
              repository={repository}
              step={step}
              publishes={offersPublish(repository, snapshot)}
              commit={commit}
              newBranch={newBranchAvailability(
                repository,
                snapshot.message,
                moment,
                snapshot.writes,
              )}
            />
          ) : null}
          {dirty && main && snapshot.writes ? (
            <ActionButton
              label="Start a branch"
              tooltip="Move these changes to a new branch, named after the message"
              variant="quiet"
              icon={<GitBranch />}
              availability={writeAvailability(moment)}
              busy={running === "branch"}
              onClick={() => void store.startBranch()}
            />
          ) : null}
        </div>
      ) : null}
      <LeftOut store={store} repository={repository} moment={moment} />
      <div aria-live="polite" className="empty:hidden">
        {failure ? <Failure key={failure.id}>{failure.text}</Failure> : null}
      </div>
      {link?.head === repository.branch && (link?.state === "open" || link?.state === "draft") ? (
        <PullRequestLine link={link} />
      ) : null}
    </div>
  );
}
