import type { ForgeIssue, ForgePullRequest } from "@whaleshark/protocol";
import {
  CircleCheck,
  CircleDot,
  GitMerge,
  GitPullRequest,
  GitPullRequestClosed,
  GitPullRequestDraft,
} from "lucide-react";
import { useContext } from "react";
import { Copy } from "lucide-react";
import { IconButton } from "../ui/IconButton";
import { showView } from "../history/history";
import { linkColors } from "../ui/github";
import { useForge } from "./reads";
import { cx } from "../ui/classes";
import { Revealed } from "../ui/Revealed";
import { DetailSection } from "../ui/ItemColumns";
import { ItemEdits, type EditField } from "./ItemFrame";
import type { Row } from "./navigation";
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
  "needs-action": "Needs action",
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

function Person({ login, note }: { login: string; note?: string }) {
  const who = useWho();
  return (
    <span className="flex min-w-0 items-center gap-2 text-small">
      <Avatar login={login} small />
      <span className="min-w-0 truncate" title={login}>
        <Revealed controls text={who(login)} />
      </span>
      {note && <span className="ml-auto shrink-0 text-muted">{note}</span>}
    </span>
  );
}
const reviewNotes = {
  approved: "Approved",
  "changes-requested": "Changes asked",
  commented: "Commented",
  dismissed: "Dismissed",
} as const;

export function PeopleDetails({ row }: { row: ForgeIssue | ForgePullRequest }) {
  const { edit, disabled } = useContext(ItemEdits);
  const pencil = (field: EditField, label: string) => ({
    label,
    run: edit?.[field],
    disabled,
  });
  const reviewed = "reviews" in row ? row.reviews : [];
  const latest = new Map<string, string>();
  for (const r of reviewed) if (r.author) latest.set(r.author.login, reviewNotes[r.state]);
  const unmerged = row.state === "open" || row.state === "draft";
  const waiting = "requestedReviewers" in row && unmerged ? row.requestedReviewers : [];
  return (
    <>
      {"requestedReviewers" in row && (
        <DetailSection
          title="Reviewers"
          empty={!waiting.length && !latest.size}
          edit={pencil("reviewers", "Edit reviewers")}
        >
          {waiting.map((r) => (
            <Person key={r.login} login={r.login} note="Waiting" />
          ))}
          {[...latest]
            .filter(([login]) => !row.requestedReviewers.some((r) => r.login === login))
            .map(([login, note]) => (
              <Person key={login} login={login} note={note} />
            ))}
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
export function RelatedRow({
  item,
  pull,
  onOpen,
}: {
  item: Related;
  pull: boolean;
  onOpen: () => void;
}) {
  return (
    <button
      type="button"
      className="flex w-full min-w-0 items-center gap-2 rounded-row px-1 py-0.5 text-left text-small hover:bg-hover"
      onClick={onOpen}
    >
      <RelatedIcon pull={pull} state={item.state} />
      <span className="shrink-0 text-muted">#{item.number}</span>{" "}
      <span className="min-w-0 truncate">
        <Revealed controls text={item.title} />
      </span>
      <span className="sr-only">, {item.state}</span>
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
