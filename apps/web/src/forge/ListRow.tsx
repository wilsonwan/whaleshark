import {
  CircleCheck,
  CircleDashed,
  CircleDot,
  CircleX,
  MessageSquare,
  SquareTerminal,
} from "lucide-react";
import { ProjectIcon } from "../projects/ProjectIcon";
import { states } from "../sessions/SessionRow";
import type { Project } from "../sessions/model";
import { useState, type KeyboardEvent, type Ref } from "react";
import type { ForgeIssueSummary, ForgePullRequestSummary } from "@whaleshark/protocol";
import { useSessionReference } from "../sessions/data";
import { openSession } from "../sessions/open";
import { agoText } from "../sessions/time";
import { displayTitle } from "../sessions/title";
import { linkColors } from "../ui/github";
import { Revealed } from "../ui/Revealed";
import { date, resultTone, RowIcon } from "./Rows";
import type { Grouped } from "./groups";
import { tabs, type Row, type Tab } from "./navigation";
import { isUnread } from "./seen";

type Pull = ForgePullRequestSummary;

export function checksCell({ checks }: Pull) {
  const { summary, counts } = checks;
  if (summary === "none") return null;
  if (summary === "failed")
    return { text: counts.failed > 1 ? "Failed " + counts.failed : "Failed", tone: "failed" };
  if (summary === "pending") return { text: "Running", tone: "pending" };
  return { text: "Passed", tone: "passed" };
}
export function reviewCell({ review, state }: Pull, asked = false) {
  if (state === "merged" || state === "closed" || !review) return null;
  if (asked && review !== "approved" && review !== "changes-requested")
    return { text: "You", tone: "you" };
  return review === "approved"
    ? { text: "Approved", tone: "approved" }
    : review === "changes-requested"
      ? { text: "Changes asked", tone: "changes-requested" }
      : { text: "Waiting", tone: null };
}
/**
  What still stands in the way of a pull request GitHub would merge: failed or running checks
  and requested changes. Empty when nothing does.
*/
export function mergeCaveats({ checks, review }: Pick<Pull, "checks" | "review">) {
  return [
    checks.summary === "failed" && "Checks failed",
    checks.summary === "pending" && "Checks are running",
    review === "changes-requested" && "Changes asked for",
  ].filter((caveat): caveat is string => !!caveat);
}

export function mergeCell(row: Pull) {
  const { mergeable, state } = row;
  if (state === "merged" || state === "closed") return null;
  const text = {
    clean: "Ready",
    unstable: "Ready",
    behind: "Behind",
    blocked: "Blocked",
    conflicting: "Conflicts",
    draft: "Draft",
    unknown: null,
  }[mergeable];
  if (!text) return null;
  if (text === "Ready" && mergeCaveats(row).length) return { text: "Can merge", tone: null };
  return {
    text,
    tone: mergeable === "conflicting" ? "failed" : text === "Ready" ? "passed" : null,
  };
}

export function pullCells(row: Pull, asked = false) {
  return [
    { name: "Checks", cell: checksCell(row) },
    { name: "Review", cell: reviewCell(row, asked) },
    { name: "Merge", cell: mergeCell(row) },
  ];
}

const rowUnread = (row: Row, projectId: string) => "unread" in row && isUnread(row, projectId);

export function listRowName(row: Row, project?: string, unread = false) {
  const parts = ["#" + row.number, row.title];
  if ("status" in row) parts.push([row.status, row.result].filter(Boolean).join(" "));
  else parts.push(row.state);
  if ("checks" in row)
    for (const { name, cell } of pullCells(row))
      if (cell) parts.push(name.toLowerCase() + " " + cell.text.toLowerCase());
  if (unread) parts.push("unread");
  if (project) parts.push(project);
  return parts.join(" · ");
}

function Ago({ time }: { time: number }) {
  return <span title={date(time)}>{agoText(time, Date.now())}</span>;
}

function Tags({ row }: { row: ForgeIssueSummary | Pull }) {
  return (
    <>
      {row.labels.map((label) => (
        <span
          key={label.name}
          className="max-w-40 truncate rounded-mark bg-fill-strong px-1.25 text-meta"
          title={label.description ?? undefined}
        >
          <Revealed controls text={label.name} />
        </span>
      ))}
      {row.labelsMore && <span className="text-meta">more labels</span>}
    </>
  );
}

const cellIcons = {
  passed: CircleCheck,
  approved: CircleCheck,
  failed: CircleX,
  "changes-requested": CircleX,
  pending: CircleDot,
  you: states["needs-you"][0],
} as const;
const cellColumns = ["@3xl:col-start-3", "@3xl:col-start-4", "@3xl:col-start-5"];
const rowGrid =
  "grid grid-cols-[1rem_minmax(0,1fr)_auto] gap-x-2.5 @3xl:grid-cols-[1rem_minmax(0,1fr)_7rem_7rem_7rem_2.5rem]";

function cellTone(tone: string | null) {
  if (tone === "you") return "text-appr-badge-fg";
  if (tone === "pending") return "text-working";
  return tone ? resultTone(tone) : "text-muted";
}

type CellValue = { text: string; tone: string | null } | null;

function Cell({ cell, column }: { cell: CellValue; column: string }) {
  const Icon = cell?.tone ? cellIcons[cell.tone as keyof typeof cellIcons] : CircleDashed;
  return (
    <span
      className={
        "flex min-w-0 items-center gap-1 text-small @3xl:row-span-2 @3xl:row-start-1 @3xl:self-center " +
        column +
        " " +
        cellTone(cell?.tone ?? null)
      }
    >
      {cell && (
        <>
          <Icon aria-hidden className="size-3.5 shrink-0" />
          <span className="truncate">{cell.text}</span>
        </>
      )}
    </span>
  );
}

function Meta({ row, project }: { row: Row; project?: Project }) {
  return (
    <span className="flex min-w-0 items-center gap-1.5 text-small text-muted @3xl:col-start-2 @3xl:row-start-2">
      {project && (
        <>
          <ProjectIcon project={project.id} name={project.name} size="size-3.5" />
          <span className="truncate">
            <Revealed controls text={project.name} />
          </span>
        </>
      )}
      <span className="shrink-0">#{row.number}</span>
      <span className="min-w-0 truncate">
        <Revealed
          controls
          text={
            "workflow" in row
              ? [row.workflow, row.branch, row.event, row.actor?.login ?? "ghost"]
                  .filter(Boolean)
                  .join(" · ")
              : "checks" in row || row.assignees.length === 0
                ? (row.author?.login ?? "ghost")
                : (row.author?.login ?? "ghost") +
                  " · assigned to " +
                  row.assignees.map((a) => a.login).join(", ") +
                  (row.assigneesMore ? " and others" : "")
          }
        />
      </span>
      {"stateReason" in row && row.comments > 0 && (
        <span className="flex shrink-0 items-center gap-0.5">
          <MessageSquare aria-hidden className="size-3" />
          {row.comments}
        </span>
      )}
    </span>
  );
}

export function ListRowContent({
  row,
  project,
  asked = false,
}: {
  row: Row;
  project?: Project;
  asked?: boolean;
}) {
  const cells = "checks" in row ? pullCells(row, asked) : null;
  return (
    <span className={rowGrid + " items-center"}>
      <RowIcon row={row} className="row-span-2 self-start mt-0.5" />
      <span className="col-start-2 flex min-w-0 items-center gap-1.5 font-medium">
        {rowUnread(row, project?.id ?? "") && (
          <span aria-hidden data-unread className="size-1.5 shrink-0 rounded-full bg-accent" />
        )}
        <span className="min-w-0 truncate">
          <Revealed controls text={row.title} />
        </span>
        {"labels" in row && <Tags row={row} />}
      </span>
      <span className="col-start-3 row-start-1 text-right text-small text-muted @3xl:col-start-6 @3xl:row-span-2">
        <Ago time={"workflow" in row ? row.createdAt : row.updatedAt} />
      </span>
      <span className="col-span-2 col-start-2 flex min-w-0 flex-wrap items-center gap-x-3 @3xl:contents">
        <Meta row={row} project={project} />
        {cells?.map(({ name, cell }, i) => (
          <Cell key={name} cell={cell} column={cellColumns[i]!} />
        ))}
      </span>
    </span>
  );
}

export function GroupHeading({
  title,
  count,
  columns,
}: {
  title: string;
  count: string;
  columns: boolean;
}) {
  return (
    <li className="mt-4 flex gap-1 border-b border-line px-2 pb-1.5 text-small text-muted first:mt-0">
      <span className={rowGrid + " flex-1"}>
        <h3 className="col-span-2 col-start-1 font-medium">
          {title} <span className="ml-1 font-normal">{count}</span>
        </h3>
        {columns &&
          ["Checks", "Review", "Merge"].map((name, i) => (
            <span
              key={name}
              aria-hidden
              className={"hidden @3xl:block @3xl:row-start-1 " + cellColumns[i]}
            >
              {name}
            </span>
          ))}
      </span>
      <span className="w-7 shrink-0" />
    </li>
  );
}

export interface Listed {
  key: string;
  row: Row;
  project: Project;
  asked: boolean;
  id: string;
  open: () => void;
}

export function RowList({
  tab,
  groups,
  count,
  listRef,
  showProject = true,
}: {
  tab: Tab;
  groups: Grouped<Listed>[];
  count: number;
  listRef?: Ref<HTMLUListElement>;
  showProject?: boolean;
}) {
  const [active, setActive] = useState<string>();
  const keys = groups.flatMap((group) => group.items.map((item) => item.key));
  const tabbable = active !== undefined && keys.includes(active) ? active : keys[0];
  return (
    <ul
      data-focus=""
      tabIndex={-1}
      ref={listRef}
      aria-label={tabs[tab] + " (" + count + ")"}
      className="@container"
      onKeyDown={moveAmongRows}
    >
      {groups.flatMap((group) => [
        tab !== "runs" && (
          <GroupHeading
            key={"group:" + group.title}
            title={group.title}
            count={group.count ?? String(group.items.length)}
            columns={tab === "pullRequests"}
          />
        ),
        ...group.items.map((item) => (
          <li
            key={item.key}
            className="flex items-center gap-1 border-b border-line px-2 py-2 hover:bg-hover"
          >
            <button
              type="button"
              data-row={item.id}
              tabIndex={item.key === tabbable ? 0 : -1}
              aria-label={listRowName(
                item.row,
                showProject ? item.project.name : undefined,
                rowUnread(item.row, item.project.id),
              )}
              className="block min-w-0 flex-1 text-left"
              onFocus={() => setActive(item.key)}
              onClick={item.open}
            >
              <ListRowContent row={item.row} project={item.project} asked={item.asked} />
            </button>
            <span className="flex w-7 shrink-0 flex-col">
              {"sessions" in item.row && <RowSessions ids={item.row.sessions} />}
            </span>
          </li>
        )),
      ])}
    </ul>
  );
}

/** Up, Down, Home and End move between rows; Right and Left move to a row's sessions and back. */
function moveAmongRows(event: KeyboardEvent<HTMLUListElement>) {
  const target = event.target as HTMLElement;
  const row = target.closest("li");
  if (!row || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  const rows = [...event.currentTarget.querySelectorAll<HTMLElement>("button[data-row]")];
  const own = row.querySelector<HTMLElement>("button[data-row]");
  const at = own ? rows.indexOf(own) : -1;
  const next =
    event.key === "ArrowDown"
      ? rows[at + 1]
      : event.key === "ArrowUp"
        ? rows[at - 1]
        : event.key === "Home"
          ? rows[0]
          : event.key === "End"
            ? rows.at(-1)
            : event.key === "ArrowRight" && target === own
              ? row.querySelector<HTMLElement>("button[data-session]:not(:disabled)")
              : event.key === "ArrowLeft" && target !== own
                ? own
                : undefined;
  if (!next) return;
  event.preventDefault();
  next.focus();
}

export function RowSessions({ ids }: { ids: readonly string[] }) {
  return ids.slice(0, 3).map((id) => <RowSession key={id} id={id} />);
}
function RowSession({ id }: { id: string }) {
  const { state, source } = useSessionReference(id);
  const session = state?.sessions.find((s) => s.id === id);
  const title = session ? displayTitle(session.title) : "";
  return (
    <button
      type="button"
      data-session=""
      tabIndex={-1}
      disabled={!session}
      title={session ? "Session: " + title : "Session not available here"}
      className={
        "grid size-7 shrink-0 place-items-center rounded-row hover:bg-hover disabled:opacity-50 " +
        linkColors.open
      }
      onClick={() => {
        if (source && session) openSession(source, session);
      }}
    >
      <SquareTerminal aria-hidden className="size-4" />
      <span className="sr-only">
        {session ? (
          <>
            Session: <Revealed controls text={title} />
          </>
        ) : (
          "Session not available here"
        )}
      </span>
    </button>
  );
}
