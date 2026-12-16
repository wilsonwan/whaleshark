import { linkColors } from "../ui/github";
import { ok } from "../sessions/project-actions";
import { Watch } from "./Watch";
import { showView } from "../history/history";
import type { Session } from "../sessions/model";
import { ArrowUp, CircleCheck, CircleDashed, CircleX, Clock, RefreshCw } from "lucide-react";
import { useLayoutEffect, useRef } from "react";
import { Badge } from "../ui/Badge";
import { Button } from "../ui/Button";
import { Tooltip } from "../ui/Tooltip";
import { requestFocus } from "./focus";
import { ActionButton } from "./ActionButton";
import { pushAvailability, refreshAvailability, type Moment } from "./model";
import { plainText } from "./paths";
import { diagnostic, githubAddress, offerPublish, publishAvailability } from "./publish";
import { useGitSource, type GitRepository, type LinkedPullRequest } from "./source";
import type { GitSnapshot, GitStore } from "./store";

export interface PullRequestProps {
  store: GitStore;
  snapshot: GitSnapshot;
  repository: GitRepository;
  moment: Moment;
}

const states = { open: "Open", draft: "Draft", merged: "Merged", closed: "Closed" };
const checkIcons = {
  failed: <CircleX className="text-error" />,
  passed: <CircleCheck className="text-done" />,
  pending: <Clock className="text-muted" />,
  none: <CircleDashed className="text-muted" />,
};

function Checks({ checks }: { checks: LinkedPullRequest["checks"] }) {
  const {
    summary,
    counts: { passed, failed, pending, skipped },
    items,
    truncated,
  } = checks;
  const total = passed + failed + pending + skipped;
  const words = {
    none: "No checks",
    pending: `Checks running: ${pending} of ${total}`,
    passed: skipped
      ? `${passed} of ${total} checks passed`
      : passed === 1
        ? "1 check passed"
        : `All ${passed} checks passed`,
    failed: `${failed} of ${total} checks failed`,
  };
  const label = (
    <span className="inline-flex items-center gap-1 [&_svg]:size-3.5">
      {checkIcons[summary]}
      {words[summary]}
      {skipped ? `, ${skipped} skipped` : null}
    </span>
  );
  if (!items.length) return label;
  const ordered = items.toSorted(
    (a, b) => Number(b.state === "failed") - Number(a.state === "failed"),
  );
  return (
    <details open={failed > 0}>
      <summary className="cursor-pointer">{label}</summary>
      <ul aria-label={`Checks, ${items.length}`} className="max-h-40 overflow-y-auto py-1">
        {ordered.map((item, index) => {
          const name = plainText(item.name);
          const url = githubAddress(item.url);
          return (
            <li
              key={index}
              aria-label={`${name}, ${item.state}`}
              className="flex justify-between gap-2"
            >
              {url ? (
                <a className="underline" href={url} target="_blank" rel="noreferrer">
                  {name}
                </a>
              ) : (
                <span>{name}</span>
              )}
              <span className="text-muted">{item.state}</span>
            </li>
          );
        })}
      </ul>
      {truncated ? (
        <p>
          Showing {items.length} of {total} checks.
        </p>
      ) : null}
    </details>
  );
}

export function PullRequestSection({
  session,
  store,
  snapshot,
  repository,
  moment,
}: PullRequestProps & { session: Session }) {
  const git = useGitSource();
  const connection = git.connection();
  const section = useRef<HTMLElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const { reading, account, readError, form } = snapshot;
  const wasOpen = useRef(false);
  useLayoutEffect(() => {
    if (wasOpen.current && !form) (trigger.current ?? section.current)?.focus();
    wasOpen.current = !!form;
  }, [form]);
  const link = reading?.pullRequest;
  const url = githubAddress(link?.url);
  const error =
    reading?.repository && account && account.state !== "signed-in"
      ? diagnostic(account.message)
      : readError;
  const availability = publishAvailability(repository, moment, snapshot);
  const update =
    link &&
    (link.state === "open" || link.state === "draft") &&
    link.head === repository.branch &&
    repository.upstream &&
    !repository.upstream.gone &&
    (repository.upstream.ahead ?? 0) > 0;
  return (
    <section
      ref={section}
      tabIndex={-1}
      aria-label="Pull request"
      className="mx-3 mt-2 flex flex-col items-start gap-1.5 rounded-lg bg-surface px-2 py-2 text-small wrap-anywhere"
    >
      {link ? (
        <>
          <div className="flex items-start gap-2">
            <strong>
              #{link.number} {plainText(link.title)}
            </strong>
            <Badge>
              <span className={linkColors[link.state]}>{states[link.state]}</span>
            </Badge>
          </div>
          <p className="text-muted">
            {plainText(link.head)} → {plainText(link.base)}
          </p>
          <Checks checks={link.checks} />
          <Watch
            session={session}
            target={{
              repository: reading.linkedRepository,
              number: link.number,
              state: link.state,
              identity: store,
              offline: !moment.connected,
              stale: snapshot.readingConnection !== connection,
              current: () => store.isAttached() && git.connection() === connection,
              verify: async (id) => {
                const result = await git.getPullRequest(id);
                if (!result.ok) return result;
                const { linkedRepository: repo, pullRequest: pull } = result.value;
                return ok(
                  !!repo &&
                    repo.forge === reading.linkedRepository?.forge &&
                    repo.owner.toLowerCase() === reading.linkedRepository.owner.toLowerCase() &&
                    repo.name.toLowerCase() === reading.linkedRepository.name.toLowerCase() &&
                    pull?.number === link.number &&
                    (pull.state === "open" || pull.state === "draft"),
                );
              },
              refresh: () => store.readPullRequest("force"),
            }}
          />
          <div className="flex flex-wrap items-center gap-2">
            <Button
              onClick={() =>
                showView({
                  kind: "forge",
                  machine: session.machine,
                  project: session.project,
                  tab: "pullRequests",
                  item: String(link.number),
                  origin: { session: session.id, url },
                })
              }
            >
              Open in Forge
            </Button>
            {url ? (
              <a className="underline" target="_blank" rel="noreferrer" href={url}>
                Open on GitHub
              </a>
            ) : null}
            <ActionButton
              label="Refresh"
              icon={<RefreshCw />}
              availability={refreshAvailability(moment)}
              tooltip="Refresh pull request"
              onClick={() => store.readPullRequest("force")}
            />
            {update ? (
              <ActionButton
                label={`Push to update #${link.number}`}
                tooltip="Push to the remote"
                icon={<ArrowUp />}
                availability={pushAvailability(repository, moment)}
                onClick={() => void store.push()}
              />
            ) : null}
          </div>
        </>
      ) : reading && !reading.repository ? (
        <p>
          This repository's remote is not on GitHub, so a pull request cannot be published from
          here.
        </p>
      ) : reading && !error && account ? (
        <p>No pull request</p>
      ) : !error ? (
        <p role="status">Loading pull request…</p>
      ) : null}
      {error ? (
        <div aria-live="polite">
          <p className="whitespace-pre-wrap text-error">{error}</p>
          <Button onClick={() => store.readPullRequest("retry")} disabled={!moment.connected}>
            Try again
          </Button>
        </div>
      ) : null}
      {!form && offerPublish(snapshot) ? (
        <Tooltip content={availability.enabled ? "Publish a pull request" : availability.reason}>
          <Button
            ref={trigger}
            variant="primary"
            disabled={!availability.enabled}
            focusableWhenDisabled
            onClick={() => {
              store.openPublish();
              requestFocus("publish");
            }}
          >
            Publish
          </Button>
        </Tooltip>
      ) : null}
    </section>
  );
}
