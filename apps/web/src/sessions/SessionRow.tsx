import {
  Check,
  CircleAlert,
  CircleCheck,
  CircleDashed,
  CircleX,
  Clock,
  GitBranch,
  GitMerge,
  Eye,
  GitPullRequestClosed,
  LoaderCircle,
  Pin,
  Square,
} from "lucide-react";
import { useId, useLayoutEffect, useRef, type KeyboardEvent, type ReactNode } from "react";
import { machineDescription, directorySummary } from "../connection/status";
import type { SourceMachine } from "./data";
import { plainText } from "../git/paths";
import { Tooltip } from "../ui/Tooltip";
import { PathText } from "../git/PathText";
import { Badge } from "../ui/Badge";
import { cx } from "../ui/classes";
import { cut } from "../ui/cut";
import { Revealed } from "../ui/Revealed";
import { requestLabels } from "../requests/model";
import type { Section, Session } from "./model";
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

const agentNameBound = 100;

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

/** The time a row shows, which depends on where the row is. */
export function rowTime(session: Session, section: Section, now: number): string {
  if (section === "snoozed" && session.snoozedUntil !== null) {
    return untilText(session.snoozedUntil, now);
  }
  if (section === "archived" && session.archivedAt !== null) {
    return sinceText(session.archivedAt, now);
  }
  return sinceText(session.lastActivity, now);
}

const stateIcons: Record<string, ReactNode> = {
  working: <LoaderCircle className="animate-spin text-working" data-icon="working" />,
  error: <CircleAlert className="text-error" data-icon="error" />,
  done: <Check className="text-done" data-icon="done" />,
  stopped: <Square className="text-muted" data-icon="stopped" />,
};

function StateDisplay({ session }: { session: Session }) {
  if (session.state === "needs-you") {
    return <Badge variant="approval">{requestLabels[session.request.kind]}</Badge>;
  }
  return (
    <span className="flex shrink-0 items-center gap-1 text-meta text-muted [&_svg]:size-3 [&_svg]:stroke-2">
      {stateIcons[session.state]}
      {stateLabels[session.state]}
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
}

const rowBase = cx(
  "flex w-full min-w-0 flex-col gap-0.5 rounded-md border px-2.5 py-1.5 text-left",
  "transition-colors outline-offset-[-2px]",
);

function rowLook(section: Section, current: boolean) {
  if (current) return "border-line-strong bg-active";
  return section === "needs-you"
    ? "border-transparent bg-elevated hover:bg-hover"
    : "border-transparent hover:bg-hover";
}

function TitleLine({
  session,
  time,
  children,
}: {
  session: Session;
  time: string;
  children: ReactNode;
}) {
  return (
    <span className="flex min-w-0 items-center gap-1.5">
      {session.unread ? (
        <span aria-hidden data-unread className="size-1.5 shrink-0 rounded-full bg-accent" />
      ) : null}
      {session.pinnedAt !== null ? (
        <Pin aria-hidden data-pinned className="size-3 shrink-0 stroke-2 text-muted" />
      ) : null}
      {children}
      <span className="ml-auto shrink-0 pl-1 text-meta text-subtle">{time}</span>
    </span>
  );
}

type Summary = NonNullable<Session["pullRequest"]>;

const pullRequestIcons = {
  none: <CircleDashed className="text-muted" data-icon="none" />,
  pending: <Clock className="text-working" data-icon="pending" />,
  failed: <CircleX className="text-error" data-icon="failed" />,
  passed: <CircleCheck className="text-done" data-icon="passed" />,
  merged: <GitMerge className="text-done" data-icon="merged" />,
  closed: <GitPullRequestClosed className="text-muted" data-icon="closed" />,
};

function pullRequestDescription({ number, state, checks, failed, pending, watch }: Summary) {
  const status = {
    none: "no checks",
    pending: `${pending} ${pending === 1 ? "check" : "checks"} pending`,
    failed: `${failed} ${failed === 1 ? "check" : "checks"} failed`,
    passed: "checks passed",
  };
  const suffix =
    watch?.state === "on" ? ", watched" : watch?.state === "paused" ? ", watch paused" : "";
  return `pull request ${number}, ${state}, ${status[checks]}${suffix}`;
}

function PullRequestBadge({ summary }: { summary: Summary }) {
  const { number, state, checks } = summary;
  const icon = state === "merged" || state === "closed" ? state : checks;
  return (
    <Badge className="shrink-0">
      <span aria-hidden className="flex items-center gap-1 [&_svg]:size-3">
        {pullRequestIcons[icon]}#{number}
        {(summary.watch?.state === "on" || summary.watch?.state === "paused") && (
          <Eye data-icon="watched" />
        )}
      </span>
    </Badge>
  );
}

function Details({ session, project }: { session: Session; project: string }) {
  return (
    <>
      <span className="flex min-w-0 items-center gap-2">
        <span className="flex min-w-0 flex-1 items-center gap-1.5">
          <span className="flex min-w-0">
            <Badge>{project}</Badge>
          </span>
          <span data-agent className="min-w-0 shrink-[1000] truncate text-meta text-subtle">
            <Revealed text={cut(session.agentName, agentNameBound)} />
          </span>
        </span>
        {session.startedBy && <Badge className="shrink-0">Agent</Badge>}
        {session.worktree && <GitBranch aria-hidden className="size-3 shrink-0 text-muted" />}
        {session.pullRequest ? <PullRequestBadge summary={session.pullRequest} /> : null}
        <StateDisplay session={session} />
      </span>
      {session.hold ? (
        <span className="text-meta text-muted wrap-anywhere">
          In the background: <Revealed text={session.hold.reason} />
        </span>
      ) : null}
    </>
  );
}

export interface SessionRowProps {
  subagents?: { open: boolean; elsewhere: boolean; count: number; waiting: boolean } | undefined;
  machine?: SourceMachine;
  session: Session;
  project: string;
  section: Section;
  now: number;
  /** The session open in the centre. */
  current: boolean;
  /** The one row of the lists in the tab order. */
  tabbable: boolean;
  onOpen: () => void;
  onContextMenu: (point: { x: number; y: number }) => void;
  keys: RowKeys;
}

/** A session row. Two lines: title and time, then project and state. */
export function SessionRow({
  subagents,
  machine,
  session,
  project,
  section,
  now,
  current,
  tabbable,
  onOpen,
  onContextMenu,
  keys,
}: SessionRowProps) {
  const descriptionId = useId();
  const count = subagents && !subagents.open ? `${subagents.count} subagents running` : null;
  const launcher = useOrigin(session.parent ? null : session.startedBy, session.project);
  const started = launcher && `Started by ${launcher.name}`;
  const tree = session.worktree ? "Worktree · " + plainText(session.worktree.branch) : undefined;
  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    const plain = !event.ctrlKey && !event.altKey && !event.metaKey;
    if (!plain) return;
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
      aria-label={rowName(session, project)}
      aria-describedby={
        machine || session.pullRequest || tree || started || subagents ? descriptionId : undefined
      }
      aria-current={current ? "page" : undefined}
      tabIndex={tabbable ? 0 : -1}
      onClick={onOpen}
      onKeyDown={onKeyDown}
      onContextMenu={(event) => {
        event.preventDefault();
        onContextMenu({ x: event.clientX, y: event.clientY });
      }}
      className={cx(
        rowBase,
        rowLook(section, current),
        "cursor-default select-none",
        machine && directorySummary(machine).tone !== "connected" && "text-muted [&_*]:text-muted",
      )}
    >
      <TitleLine session={session} time={rowTime(session, section, now)}>
        <span
          className={cx(
            "min-w-0 flex-1 truncate font-medium",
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
        {subagents?.waiting && (
          <Badge variant="approval" className="shrink-0">
            Needs you
          </Badge>
        )}
      </TitleLine>
      <Details session={session} project={project} />
      {machine && (
        <span className="truncate text-meta text-muted">{machineDescription(machine)}</span>
      )}
      {machine || session.pullRequest || tree || started || subagents ? (
        <span id={descriptionId} className="sr-only">
          {[
            session.pullRequest && pullRequestDescription(session.pullRequest),
            tree,
            started,
            count,
            subagents?.waiting && "A subagent needs you",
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

/** The row while its title is edited. Enter or leaving the field saves, Escape cancels. */
export function RenamingRow({
  machine,
  session,
  project,
  section,
  now,
  current,
  onSave,
  onCancel,
}: Omit<SessionRowProps, "tabbable" | "onOpen" | "onContextMenu" | "keys"> & {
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
    <div data-row-id={session.id} className={cx(rowBase, rowLook(section, current))}>
      <TitleLine session={session} time={rowTime(session, section, now)}>
        <input
          ref={field}
          aria-label="Session title"
          defaultValue={session.title}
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
      <Details session={session} project={project} />
      {machine && (
        <span className="truncate text-meta text-muted">{machineDescription(machine)}</span>
      )}
    </div>
  );
}
