import type { ForgeIssue, ForgePullRequest } from "@whaleshark/protocol";
import {
  RotateCw,
  X,
  CircleCheck,
  CircleDot,
  GitMerge,
  GitPullRequest,
  GitPullRequestClosed,
  GitPullRequestDraft,
} from "lucide-react";
import { StackMerge, type StackProps } from "./StackMerge";
import { Button } from "../ui/Button";
import { Input } from "../ui/Input";
import { useContext, useState, useRef, type KeyboardEvent, type ReactNode } from "react";
import { Copy } from "lucide-react";
import { IconButton } from "../ui/IconButton";
import { showView } from "../history/history";
import { linkColors } from "../ui/github";
import { useForge, useRead } from "./reads";
import { cx } from "../ui/classes";
import { Revealed } from "../ui/Revealed";
import { DetailSection } from "../ui/ItemColumns";
import { ItemEdits, type EditField } from "./ItemFrame";
import type { Row } from "./navigation";
import { Row as Choice } from "../ui/Row";
import { Avatar } from "./Avatar";

const stateNames: Record<string, string> = {
  open: "Open",
  draft: "Draft",
  merged: "Merged",
  closed: "Closed",
  completed: "Completed",
  "not-planned": "Not planned",
  duplicate: "Duplicate",
  queued: "Queued",
  running: "Running",
  waiting: "Waiting",
  passed: "Passed",
  failed: "Failed",
  cancelled: "Cancelled",
  skipped: "Skipped",
  "timed-out": "Timed out",
  "needs-action": "Waits for your yes",
  neutral: "Neutral",
};
const stateTones: Record<string, string> = {
  open: linkColors.open,
  passed: linkColors.open,
  merged: linkColors.merged,
  completed: linkColors.merged,
  "not-planned": linkColors.merged,
  duplicate: linkColors.merged,
  failed: linkColors.closed,
  "timed-out": linkColors.closed,
  running: "text-working",
  "needs-action": "text-appr-badge-fg",
};
/** The state of an item as a word. An open pull request has none: it wants to merge. */
export function StateWord({ row }: { row: Row }) {
  const pull = !("status" in row) && !("stateReason" in row);
  if (pull && row.state === "open") return null;
  const state =
    "status" in row
      ? (row.result ?? row.status)
      : "stateReason" in row && row.state === "closed" && row.stateReason
        ? row.stateReason
        : row.state;
  const closed = state === "closed" && (pull ? linkColors.closed : linkColors.merged);
  return (
    <span className={cx("font-medium", closed || stateTones[state])}>
      {stateNames[state] ?? state}
    </span>
  );
}

/** A login, or "You" when it is yours. */
export function useWho() {
  const { login: me } = useContext(ItemEdits);
  return (login: string | undefined) => (login && login === me ? "You" : (login ?? "ghost"));
}

function Person({
  login,
  note,
  remove,
  children,
}: {
  login: string;
  note?: string;
  remove?: boolean;
  children?: ReactNode;
}) {
  const { requestReviews, disabled } = useContext(ItemEdits);
  const who = useWho();
  return (
    <span className="flex min-w-0 items-center gap-2 text-small">
      <Avatar login={login} small />
      <span className="min-w-0 truncate" title={login}>
        <Revealed controls text={who(login)} />
      </span>
      {children}
      {note && <span className="ml-auto shrink-0 text-muted">{note}</span>}
      {remove !== undefined && requestReviews && (
        <IconButton
          icon={remove ? <X /> : <RotateCw />}
          disabled={disabled}
          label={(remove ? "Take back request for " : "Ask again for ") + login}
          onClick={() => requestReviews([login], remove)}
        />
      )}
    </span>
  );
}
const reviewNotes = {
  approved: "Approved",
  "changes-requested": "Changes asked",
  commented: "Commented",
  dismissed: "Dismissed",
} as const;

function ReviewPicker({ pull, waiting }: { pull: ForgePullRequest; waiting: string[] }) {
  const { owner, requestReviews, disabled } = useContext(ItemEdits);
  const load = useRead();
  const [open, show] = useState(false);
  const [names, setNames] = useState<string[]>([]);
  const [next, setNext] = useState<string>();
  function read(cursor?: string) {
    load.read(
      (f) => f.choices({ reviewers: true, cursor }),
      (page) => {
        const found = [
          ...page.assignable.items.map((p) => p.login),
          ...(page.teams?.items ?? []).map((t) => owner + "/" + t.slug),
        ];
        setNames((previous) => [...new Set(cursor ? [...previous, ...found] : found)]);
        setNext(page.next);
      },
    );
  }
  const [query, search] = useState("");
  const [selected, select] = useState<string[]>([]);
  const field = useRef<HTMLInputElement>(null);
  const results = useRef<HTMLDivElement>(null);
  function move(event: KeyboardEvent) {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const rows = [
      ...(results.current?.querySelectorAll<HTMLButtonElement>("button:enabled") ?? []),
    ];
    if (!rows.length) return;
    event.preventDefault();
    const at = rows.findIndex((row) => row === event.target);
    const next = event.key === "ArrowDown" ? at + 1 : at < 0 ? rows.length - 1 : at - 1;
    (rows[next] ?? field.current)?.focus();
  }
  function close() {
    show(false);
    select([]);
    search("");
    setNames([]);
    setNext(undefined);
    load.cancel();
  }
  if (!requestReviews) return null;
  if (!open)
    return (
      <Button
        className="self-start"
        size="small"
        variant="quiet"
        disabled={disabled}
        onClick={() => {
          show(true);
          read();
        }}
      >
        Ask for a review
      </Button>
    );
  const excluded = new Set(
    [...waiting, ...selected, pull.author?.login].map((name) => name?.toLowerCase()),
  );
  return (
    <fieldset
      data-forge-form=""
      disabled={disabled}
      className="mt-1 flex w-full min-w-0 flex-col gap-2"
    >
      <Input
        ref={field}
        onKeyDown={move}
        aria-label="Find people or teams"
        placeholder="Find people or teams"
        value={query}
        onChange={(e) => search(e.currentTarget.value)}
      />
      {load.status}
      {selected.map((name) => (
        <Person key={name} login={name}>
          <IconButton
            className="ml-auto"
            icon={<X />}
            label={"Remove " + name}
            tooltip="Remove"
            onClick={() => select(selected.filter((n) => n !== name))}
          />
        </Person>
      ))}
      <div
        ref={results}
        onKeyDown={move}
        className="flex max-h-40 flex-col gap-1 overflow-y-auto empty:hidden"
      >
        {names
          .filter(
            (name) =>
              !excluded.has(name.toLowerCase()) &&
              name.toLowerCase().includes(query.trim().toLowerCase()),
          )
          .map((name) => (
            <Choice
              title={<Person login={name} />}
              className="shrink-0 px-0! has-focus-visible:bg-hover [&_button]:after:-outline-offset-2"
              key={name}
              disabled={selected.length >= 20}
              onClick={() => {
                select([...selected, name]);
                search("");
                field.current?.focus();
              }}
            />
          ))}
      </div>
      {next && (
        <Button size="small" variant="quiet" disabled={load.busy} onClick={() => read(next)}>
          Load more reviewers
        </Button>
      )}
      <div className="mt-1 flex flex-wrap gap-1">
        <Button
          size="small"
          variant="primary"
          disabled={disabled || !selected.length || selected.some((n) => waiting.includes(n))}
          onClick={() => requestReviews(selected, false, close)}
        >
          Ask for a review
        </Button>
        <Button variant="quiet" size="small" onClick={close}>
          Cancel
        </Button>
      </div>
    </fieldset>
  );
}

export function PeopleDetails({ row }: { row: ForgeIssue | ForgePullRequest }) {
  const { edit, disabled, requestReviews, owner } = useContext(ItemEdits);
  const pencil = (field: EditField, label: string) => ({
    label,
    run: edit?.[field],
    disabled,
  });
  const reviewed = "reviews" in row ? row.reviews : [];
  const latest = new Map<string, string>();
  for (const r of reviewed) if (r.author) latest.set(r.author.login, reviewNotes[r.state]);
  const unmerged = row.state === "open" || row.state === "draft";
  const waiting =
    "requestedReviewers" in row && unmerged
      ? [
          ...row.requestedReviewers.map((r) => r.login),
          ...(row.requestedTeams ?? []).map((t) => owner + "/" + t.slug),
        ]
      : [];
  return (
    <>
      {"requestedReviewers" in row && (
        <DetailSection title="Reviewers" empty={!requestReviews && !waiting.length && !latest.size}>
          {waiting.map((r) => (
            <Person key={r} login={r} note="Waiting" remove />
          ))}
          {[...latest]
            .filter(([login]) => !row.requestedReviewers.some((r) => r.login === login))
            .map(([login, note]) => (
              <Person
                key={login}
                login={login}
                note={note}
                remove={
                  login.toLowerCase() !== row.author?.login.toLowerCase() &&
                  /^[a-zA-Z0-9_-]+$/.test(login)
                    ? false
                    : undefined
                }
              />
            ))}
          {requestReviews && <ReviewPicker key={row.number} pull={row} waiting={waiting} />}
        </DetailSection>
      )}
      <DetailSection
        title="Assigned to"
        empty={!row.assignees.length}
        edit={pencil("assignees", "Assignees")}
      >
        {row.assignees.map((a) => (
          <Person key={a.login} login={a.login} />
        ))}
        {row.assigneesMore && <span className="text-small text-muted">more assignees</span>}
      </DetailSection>
      <DetailSection
        title="Labels"
        empty={!row.labels.length && !row.labelsMore}
        edit={pencil("labels", "Labels")}
      >
        <span className="flex flex-wrap gap-1">
          {row.labels.map((label) => (
            <span
              key={label.name}
              className="max-w-full truncate rounded-full bg-control px-2 py-0.5 text-meta"
              title={label.description ?? undefined}
            >
              <Revealed controls text={label.name} />
            </span>
          ))}
          {row.labelsMore && <span className="text-meta text-muted">more labels</span>}
        </span>
      </DetailSection>
      <DetailSection
        title="Milestone"
        empty={!row.milestone}
        edit={pencil("milestone", "Milestone")}
      >
        <span className="text-small">
          <Revealed controls text={row.milestone?.title ?? ""} />
        </span>
      </DetailSection>
    </>
  );
}

type Related = { number: number; title: string; state: string };
export function ClosingDetails({ row }: { row: ForgeIssue | ForgePullRequest }) {
  const { view } = useForge();
  const pull = "threads" in row;
  const items: Related[] = (pull ? row.closesIssues : row.closedBy) ?? [];
  const more = pull ? row.closesIssuesMore : row.closedByMore;
  if (pull && !items.length) return null;
  const tab = pull ? "issues" : "pullRequests";
  return (
    <DetailSection title={pull ? "Issues" : "PRs"} empty={!items.length}>
      <ul className="flex flex-col gap-1">
        {items.map((item) => (
          <li key={item.number}>
            <RelatedRow
              item={item}
              pull={!pull}
              onOpen={() =>
                showView({
                  ...view,
                  tab,
                  answerUrl: undefined,
                  item: String(item.number),
                  job: undefined,
                  redirected: undefined,
                })
              }
            />
          </li>
        ))}
      </ul>
      {more && <p className="text-small text-muted">There are more.</p>}
    </DetailSection>
  );
}
export function PullChain({ pull, repository, ...props }: StackProps & { repository: string }) {
  const { view } = useForge();
  return (
<<<<<<< HEAD
    <>
      {pull.chain && (
        <nav
          aria-label="Pull request chain"
          className="flex flex-wrap items-center gap-1 text-muted"
        >
          {pull.chain.map((item) => (
            <RelatedRow
              key={item.number}
              item={item}
              pull
              current={item.number === pull.number}
              onOpen={() =>
                showView({
                  ...view,
                  repository,
                  origin: undefined,
                  item: String(item.number),
                  job: undefined,
                  redirected: undefined,
                })
              }
            />
          ))}
        </nav>
      )}
      <StackMerge pull={pull} {...props} />
    </>
=======
    <nav aria-label="Pull request chain" className="flex flex-wrap items-center gap-1 text-muted">
      {pull.chain.map((item) => (
        <RelatedRow
          key={item.number}
          item={item}
          pull
          current={item.number === pull.number}
          onOpen={() =>
            showView({
              ...view,
              repository,
              origin: undefined,
              answerUrl: item.number === pull.number ? view.answerUrl : undefined,
              item: String(item.number),
              job: undefined,
              redirected: undefined,
            })
          }
        />
      ))}
    </nav>
>>>>>>> 8300bfc966 (Open local commits and pull requests directly from answers)
  );
}

export function RelatedRow({
  item,
  pull,
  onOpen,
  current,
}: {
  current?: boolean;
  item: Related;
  pull: boolean;
  onOpen: () => void;
}) {
  return (
    <button
      type="button"
      aria-current={current ? "page" : undefined}
      className={cx(
        "flex min-w-0 items-center gap-2 rounded-row px-1 py-0.5 text-left text-small hover:bg-hover",
        current === undefined ? "w-full" : "max-w-full",
        current && "font-medium text-primary",
      )}
      onClick={onOpen}
    >
      {current === undefined && <RelatedIcon pull={pull} state={item.state} />}
      <span className="shrink-0 text-muted">#{item.number}</span>{" "}
      <span className="min-w-0 truncate">
        <Revealed controls text={item.title} />
      </span>
      {current === undefined ? (
        <span className="sr-only">, {item.state}</span>
      ) : (
        <span className="shrink-0">
          · {item.state}
          {current && " · Here"}
        </span>
      )}
    </button>
  );
}
function RelatedIcon({ pull, state }: { pull: boolean; state: string }) {
  const Icon = pull
    ? state === "merged"
      ? GitMerge
      : state === "closed"
        ? GitPullRequestClosed
        : state === "draft"
          ? GitPullRequestDraft
          : GitPullRequest
    : state === "open"
      ? CircleDot
      : CircleCheck;
  const tone =
    state === "open"
      ? linkColors.open
      : state === "merged"
        ? linkColors.merged
        : state === "closed" && !pull
          ? linkColors.merged
          : linkColors.draft;
  return <Icon aria-hidden className={"size-3.5 shrink-0 " + tone} />;
}

export function CommitHash({ id }: { id: string }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <code aria-hidden className="font-code text-code" title={id}>
        {id.slice(0, 7)}
      </code>
      <span className="sr-only">
        <Revealed controls text={id} />
      </span>
      <IconButton
        label="Copy commit"
        icon={<Copy />}
        onClick={() => void navigator.clipboard?.writeText(id)}
      />
    </span>
  );
}
