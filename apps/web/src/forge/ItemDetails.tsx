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
import { Revealed } from "../ui/Revealed";
import { DetailSection, ItemEdits, type EditField } from "./ItemFrame";
import type { Row } from "./navigation";
import { asksYou } from "./row-words";
import { RowIcon } from "./Rows";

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
export function StateChip({ row }: { row: Row | ForgePullRequest }) {
  const { login } = useContext(ItemEdits);
  const asked = "requestedReviewers" in row && asksYou(row, login);
  const state =
    "status" in row
      ? (row.result ?? row.status)
      : "stateReason" in row && row.state === "closed" && row.stateReason
        ? row.stateReason
        : row.state;
  return (
    <span className="inline-flex items-center gap-1 rounded-full bg-fill-strong py-0.5 pr-2 pl-1.5 font-medium">
      <RowIcon row={row} asked={asked} className="size-3.5" />
      {stateNames[state] ?? state}
    </span>
  );
}

function Person({ login, note }: { login: string; note?: string }) {
  return (
    <span className="flex min-w-0 items-center justify-between gap-2 text-small">
      <span className="min-w-0 truncate">
        <Revealed controls text={login} />
      </span>
      {note && <span className="shrink-0 text-muted">{note}</span>}
    </span>
  );
}
const none = <span className="text-small text-muted">None</span>;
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
  return (
    <>
      {"requestedReviewers" in row && (
        <DetailSection title="Reviewers" edit={pencil("reviewers", "Edit reviewers")}>
          {(row.state === "open" || row.state === "draft") &&
            row.requestedReviewers.map((r) => (
              <Person key={r.login} login={r.login} note="Waiting" />
            ))}
          {[...latest]
            .filter(([login]) => !row.requestedReviewers.some((r) => r.login === login))
            .map(([login, note]) => (
              <Person key={login} login={login} note={note} />
            ))}
          {!(row.state === "open" || row.state === "draft" ? row.requestedReviewers.length : 0) &&
            !latest.size &&
            none}
        </DetailSection>
      )}
      <DetailSection title="Assigned to" edit={pencil("assignees", "Assignees")}>
        {row.assignees.map((a) => (
          <Person key={a.login} login={a.login} />
        ))}
        {row.assigneesMore && <span className="text-small text-muted">more assignees</span>}
        {!row.assignees.length && none}
      </DetailSection>
      <DetailSection title="Labels" edit={pencil("labels", "Labels")}>
        <span className="flex flex-wrap gap-1">
          {row.labels.map((label) => (
            <span
              key={label.name}
              className="max-w-full truncate rounded-full border border-line px-2 text-meta"
              title={label.description ?? undefined}
            >
              <Revealed controls text={label.name} />
            </span>
          ))}
          {row.labelsMore && <span className="text-meta text-muted">more labels</span>}
          {!row.labels.length && none}
        </span>
      </DetailSection>
      <DetailSection title="Milestone" edit={pencil("milestone", "Milestone")}>
        {row.milestone ? (
          <span className="text-small">
            <Revealed controls text={row.milestone.title} />
          </span>
        ) : (
          none
        )}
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
  if (!items.length) return null;
  const tab = pull ? "issues" : "pullRequests";
  return (
    <DetailSection title={pull ? "Issues" : "Pull requests"}>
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
