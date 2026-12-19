import { maxTitleLength } from "@whaleshark/protocol";
import { ConnectionIcon } from "../machines/ConnectionIcon";
import { linkColors } from "../ui/github";
import { pullRequestDescription, pullRequestIcons } from "./PullRequestChip";
import {
  Check,
  CircleAlert,
  CirclePlay,
  Circle,
  Square,
  CircleDot,
  CircleCheck,
  CircleOff,
  Workflow,
} from "lucide-react";
import { AgentMark } from "../agent-line/AgentMark";
import { ProjectIcon } from "../projects/ProjectIcon";
import { useRowIcon } from "./row-icon";
import { useIssueLink } from "./issue-link";
import { useId, useLayoutEffect, useRef, type KeyboardEvent, type ReactNode } from "react";
import { machineDescription, directorySummary } from "../connection/status";
import type { SourceMachine } from "./data";
import { plainText } from "../git/paths";
import { Tooltip } from "../ui/Tooltip";
import { PathText } from "../git/PathText";
import { Badge } from "../ui/Badge";
import { cx } from "../ui/classes";
import { Revealed } from "../ui/Revealed";
import { requestLabels, type SummaryKind } from "../requests/model";
import type { Section, Session } from "./model";
import type { SelectKey } from "./selection";
import { useOrigin } from "./Origin";
import { displayTitle, newSessionTitle } from "./title";
import { sinceText, untilText } from "./time";

export { newSessionTitle, titleBound } from "./title";

const stateLabels = {
  working: "Working",
  error: "Error",
  done: "Done",
  stopped: "Stopped",
  idle: "Idle",
} as const;

/** The isolate keeps a bidirectional control in a title from reordering the rest of its line. */
export function TitleText({ title }: { title: string }) {
  return <bdi>{displayTitle(title)}</bdi>;
}

/** The state as words, with the request kind for a session that needs the user. */
export function stateText(session: Session): string {
  return session.state === "needs-you"
    ? `Needs you: ${requestLabels[session.request.kind]}`
    : stateLabels[session.state];
}

export function rowName(session: Session, project: string): string {
  return [
    session.title || newSessionTitle,
    project,
    session.agentName,
    stateText(session),
    session.hold && `working in the background: ${session.hold.reason}`,
    session.unread && "unread",
    session.pinnedAt !== null && "pinned",
  ]
    .filter(Boolean)
    .join(", ");
}

export function rowTime(session: Session, section: Section, now: number): string {
  if (section === "snoozed" && session.snoozedUntil !== null) {
    return untilText(session.snoozedUntil, now);
  }
  if (section === "archived" && session.archivedAt !== null) {
    return sinceText(session.archivedAt, now);
  }
  return sinceText(session.lastActivity, now);
}

function DecisionIcon(props: React.ComponentProps<"svg">) {
  return (
    <svg
      {...props}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinejoin="round"
      strokeLinecap="round"
    >
      <path d="M12 2 22 12 12 22 2 12zM12 8v5m0 3v.2" />
    </svg>
  );
}
export const states = {
  working: [CirclePlay, "Running", "text-working"],
  "needs-you": [DecisionIcon, "Needs you", "text-appr-badge-fg"],
  done: [Check, "Done", "text-done"],
  stopped: [Square, "Stopped", "text-muted"],
  idle: [Circle, "Idle", "text-muted"],
  error: [CircleAlert, "Error", "text-error"],
} as const;

function waitingText(session: Session, kind: SummaryKind) {
  return `A subagent needs you: ${requestLabels[kind]}. This session: ${stateText(session)}`;
}

function StateDisplay({
  session,
  waiting,
}: {
  session: Session;
  waiting?: SummaryKind | undefined;
}) {
  const kind = session.request?.kind ?? waiting;
  const shown = kind ? "needs-you" : session.state;
  const [StateIcon, label, color] = states[shown];
  const Icon = waiting && !session.request ? Workflow : StateIcon;
  return (
    <span
      title={waiting ? waitingText(session, waiting) : stateText(session)}
      className={cx(
        "ml-auto flex shrink-0 items-center gap-1 rounded-sm text-meta font-medium transition-[color,background-color,box-shadow]",
        kind && "bg-appr-badge ring-2 ring-appr-badge",
        color,
      )}
    >
      <Icon aria-hidden data-icon={shown} className="size-(--sidebar-glyph)" />
      {kind ? requestLabels[kind] : label}
    </span>
  );
}

export interface RowKeys {
  onExpand?: (open: boolean) => void;
  /** Up, Down, Home or End on the row. */
  onNavigate: (key: string) => void;
  onRename: () => void;
  /** Shift+F10 or the Menu key. */
  onMenuKey: (row: HTMLElement) => void;
  /** Ctrl+Space or Ctrl+Enter on the row. */
  onToggleSelected: () => void;
  /** Shift with Up or Down on the row. */
  onExtendSelection: (key: string) => void;
  onSelectAll: () => void;
  /** Escape. Returns whether there was a selection to clear. */
  onClearSelection: () => boolean;
}

const rowBase =
  "flex w-full min-w-0 flex-col gap-1 rounded-(--sidebar-radius) px-(--sidebar-pad) py-2.5 text-left transition-colors outline-offset-[-2px]";
function rowLook(current: boolean, selected = false) {
  if (selected) return "bg-accent-soft shadow-[inset_0_0_0_1px_var(--accent-border)]";
  return current ? "bg-active shadow-[0_1px_5px_rgb(0_0_0/0.08)]" : "group-hover/card:bg-hover";
}

function ProjectLine({
  session,
  project,
  machine,
}: {
  session: Session;
  project: string;
  machine?: SourceMachine;
}) {
  const lead = useRowIcon();
  return (
    <span className="flex w-full items-center text-meta text-muted">
      <span className="me-(--sidebar-gap) flex w-(--sidebar-icon) shrink-0 items-center justify-center">
        {lead === "agent" ? (
          <span data-agent title={session.agentName} className="flex shrink-0 items-center">
            <AgentMark agent={session.agent} />
          </span>
        ) : (
          <ProjectIcon project={session.project} name={project} />
        )}
      </span>
      <span className="session-project min-w-0 truncate">
        <Revealed text={project} />
      </span>
      {session.pinnedAt !== null && (
        <svg
          data-pinned
          aria-hidden
          className="ms-1.5 size-(--sidebar-glyph) shrink-0 fill-current"
          viewBox="0 0 24 24"
        >
          <path d="M6 2h12v3l-2 1v6l3 3v1H5v-1l3-3V6L6 5zM11 16h2v5l-1 2-1-2z" />
        </svg>
      )}
      {machine && (
        <span className="ms-auto flex max-w-[48%] shrink-0 items-center gap-1 ps-1.5 session-machine">
          <ConnectionIcon machine={machine.id} className="size-(--sidebar-glyph) shrink-0" />
          <span className="truncate">
            <Revealed text={machine.name} />
          </span>
        </span>
      )}
    </span>
  );
}

function TitleLine({
  session,
  waiting,
  children,
}: {
  session: Session;
  waiting?: SummaryKind | undefined;
  children: ReactNode;
}) {
  return (
    <span className="flex w-full items-center gap-1.5">
      {session.unread && (
        <span aria-hidden data-unread className="size-1.5 shrink-0 rounded-full bg-accent" />
      )}
      {children}
      <StateDisplay session={session} waiting={waiting} />
    </span>
  );
}

function Details({ session, branch, time }: { session: Session; branch?: string; time: string }) {
  const pr = session.pullRequest;
  const Pull = pr && pullRequestIcons[pr.state];
  const issue = useIssueLink(session);
  const Issue =
    issue?.state === "open" ? CircleDot : issue?.state === "completed" ? CircleCheck : CircleOff;
  const link =
    "inline-flex shrink-0 items-center gap-0.5 font-medium [&_svg]:size-(--sidebar-glyph)";
  return (
    <span className="flex w-full items-center gap-1.5 text-meta text-muted">
      <span className="min-w-0 flex-1 truncate" title={branch}>
        {branch && <PathText text={branch} />}
      </span>
      {issue && (
        <span
          title={"Issue #" + issue.number + " · " + issue.state}
          className={cx(
            link,
            linkColors[
              issue.state === "open" ? "open" : issue.state === "completed" ? "merged" : "draft"
            ],
          )}
        >
          <Issue />#{issue.number}
        </span>
      )}
      {pr && Pull && (
        <span title={pullRequestDescription(pr)} className={cx(link, linkColors[pr.state])}>
          <Pull data-icon={pr.state} />#{pr.number}
        </span>
      )}
      <span className="min-w-6 shrink-0 text-right text-subtle">{time}</span>
    </span>
  );
}

export interface SessionRowProps {
  subagents?:
    | { open: boolean; elsewhere: boolean; count: number; waiting: SummaryKind | undefined }
    | undefined;
  machine?: SourceMachine;
  branch?: string;
  session: Session;
  project: string;
  section: Section;
  now: number;
  current: boolean;
  /** One of the sessions chosen to act on together. */
  selected?: boolean;
  /** The one row of the lists in the tab order. */
  tabbable: boolean;
  onOpen: () => void;
  onSelect: (how: SelectKey) => void;
  onContextMenu: (point: { x: number; y: number }) => void;
  keys: RowKeys;
}

export function SessionRow({
  subagents,
  machine,
  branch,
  session,
  project,
  section,
  now,
  current,
  selected = false,
  tabbable,
  onOpen,
  onSelect,
  onContextMenu,
  keys,
}: SessionRowProps) {
  const descriptionId = useId();
  const count = subagents && !subagents.open ? `${subagents.count} subagents running` : null;
  const launcher = useOrigin(session.parent ? null : session.startedBy, session.project);
  const started = launcher && `Started by ${launcher.name}`;
  const tree = session.worktree ? "Worktree · " + plainText(session.worktree.branch) : undefined;
  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    const command = (event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey;
    if (command && (event.key === " " || event.key === "Enter")) {
      event.preventDefault();
      if (!event.repeat) keys.onToggleSelected();
      return;
    }
    if (command && event.key.toLowerCase() === "a") {
      event.preventDefault();
      keys.onSelectAll();
      return;
    }
    const plain = !event.ctrlKey && !event.altKey && !event.metaKey;
    if (!plain) return;
    if (event.key === "Escape" && keys.onClearSelection()) {
      event.preventDefault();
      return;
    }
    if (event.shiftKey && (event.key === "ArrowUp" || event.key === "ArrowDown")) {
      event.preventDefault();
      keys.onExtendSelection(event.key);
      return;
    }
    if (
      !event.shiftKey &&
      keys.onExpand &&
      (event.key === "ArrowLeft" || event.key === "ArrowRight")
    ) {
      event.preventDefault();
      keys.onExpand(event.key === "ArrowRight");
    } else if (!event.shiftKey && ["ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)) {
      event.preventDefault();
      keys.onNavigate(event.key);
    } else if (!event.shiftKey && event.key === "F2") {
      event.preventDefault();
      keys.onRename();
    } else if ((event.shiftKey && event.key === "F10") || event.key === "ContextMenu") {
      event.preventDefault();
      keys.onMenuKey(event.currentTarget);
    }
  };
  const row = (
    <button
      type="button"
      data-row-id={session.id}
      aria-label={rowName(session, project) + (selected ? ", selected" : "")}
      aria-describedby={
        machine || session.pullRequest || tree || started || subagents ? descriptionId : undefined
      }
      aria-current={current ? "page" : undefined}
      tabIndex={tabbable ? 0 : -1}
      onClick={(event) => {
        if (event.shiftKey) onSelect("range");
        else if (event.ctrlKey || event.metaKey) onSelect("toggle");
        else onOpen();
      }}
      onKeyDown={onKeyDown}
      onKeyUp={(event) => {
        // Space presses a button when it is released.
        if (event.key === " " && (event.ctrlKey || event.metaKey)) event.preventDefault();
      }}
      onContextMenu={(event) => {
        event.preventDefault();
        onContextMenu({ x: event.clientX, y: event.clientY });
      }}
      className={cx(
        rowBase,
        rowLook(current, selected),
        "cursor-default select-none",
        machine && directorySummary(machine).tone !== "connected" && "text-muted [&_*]:text-muted",
      )}
    >
      <ProjectLine session={session} machine={machine} project={project} />
      <TitleLine session={session} waiting={subagents?.waiting}>
        <span
          className={cx(
            "min-w-0 flex-1 truncate text-ui font-semibold",
            session.title ? "text-primary" : "text-muted",
          )}
        >
          <TitleText title={session.title} />
        </span>
        {subagents?.open && subagents.elsewhere && (
          <span className="text-meta text-muted">In other lists</span>
        )}
        {count && subagents && (
          <Badge className="shrink-0">
            <span role="img" aria-label={count}>
              {subagents.count}
            </span>
          </Badge>
        )}
      </TitleLine>
      <Details session={session} branch={branch} time={rowTime(session, section, now)} />
      {machine || session.pullRequest || tree || started || subagents ? (
        <span id={descriptionId} className="sr-only">
          {[
            session.pullRequest && pullRequestDescription(session.pullRequest),
            tree,
            started,
            count,
            subagents?.waiting && waitingText(session, subagents.waiting),
            machine && machineDescription(machine),
          ]
            .filter(Boolean)
            .join(", ")}
        </span>
      ) : null}
    </button>
  );
  return session.worktree || started ? (
    <Tooltip
      side="right"
      content={
        <span className="wrap-anywhere">
          {session.worktree && (
            <span className="block">
              Worktree · <PathText text={session.worktree.branch} />
            </span>
          )}
          {launcher && (
            <span className="block">
              Started by <bdi>{launcher.name}</bdi>
            </span>
          )}
        </span>
      }
    >
      {row}
    </Tooltip>
  ) : (
    row
  );
}

/** Enter or leaving the field saves, Escape cancels. */
export function RenamingRow({
  subagents,
  machine,
  branch,
  session,
  project,
  section,
  now,
  current,
  onSave,
  onCancel,
}: Omit<
  SessionRowProps,
  "tabbable" | "selected" | "onOpen" | "onSelect" | "onContextMenu" | "keys"
> & {
  onSave: (text: string) => void;
  onCancel: () => void;
}) {
  const field = useRef<HTMLInputElement>(null);
  const done = useRef(false);
  useLayoutEffect(() => {
    field.current?.focus();
    field.current?.select();
  }, []);
  const finish = (save: boolean) => {
    if (done.current) return;
    done.current = true;
    if (save) onSave(field.current?.value ?? "");
    else onCancel();
  };
  return (
    <div data-row-id={session.id} className={cx(rowBase, rowLook(current))}>
      <ProjectLine session={session} machine={machine} project={project} />
      <TitleLine session={session} waiting={subagents?.waiting}>
        <input
          ref={field}
          aria-label="Session title"
          defaultValue={session.title}
          maxLength={maxTitleLength}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              finish(true);
            } else if (event.key === "Escape") {
              event.preventDefault();
              event.stopPropagation();
              finish(false);
            }
          }}
          onBlur={() => finish(true)}
          className="-my-px h-5 min-w-0 flex-1 rounded-sm border border-line-strong bg-elevated px-1 text-ui font-medium text-primary outline-none"
        />
      </TitleLine>
      <Details session={session} branch={branch} time={rowTime(session, section, now)} />
    </div>
  );
}
