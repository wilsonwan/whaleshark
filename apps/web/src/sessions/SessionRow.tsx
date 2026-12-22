import { maxTitleLength } from "@whaleshark/protocol";
import { CloudOff } from "lucide-react";
import { useId, useLayoutEffect, useRef, type KeyboardEvent, type ReactNode } from "react";
import { AgentMark } from "../agent-line";
import { directorySummary, machineDescription } from "../connection";
import { plainText } from "../git/paths";
import { ProjectIcon } from "../projects";
import { Badge } from "../ui/Badge";
import { cx } from "../ui/classes";
import { Revealed } from "../ui/Revealed";
import type { SourceMachine } from "./data";
import { useIssueLink } from "./issue-link";
import { sentenceOf, stateText, TitleText, type Sentence } from "./look";
import { requestLabels, type Section, type Session, type SummaryKind } from "./model";
import { useOrigin } from "./Origin";
import { pullRequestLook, pullRequestMark } from "./pull-request-look";
import type { SelectKey } from "./selection";
import type { SessionFacts } from "./session-facts";
import { sinceText, untilText } from "./time";
import { newSessionTitle } from "./title";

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

function waitingText(session: Session, kind: SummaryKind) {
  return `A subagent needs you: ${requestLabels[kind]}. This session: ${stateText(session)}`;
}

const dots = {
  asks: "bg-highlight-icon",
  working: "bg-accent opacity-40 motion-safe:animate-breathe",
  unread: "bg-accent",
};

function Dot({ look, title }: { look: keyof typeof dots; title: string }) {
  return (
    <span
      title={title}
      data-mark={look}
      className={cx("mx-0.75 size-2 shrink-0 rounded-full", dots[look])}
    />
  );
}

function StateMark({ session, waiting, offline, section, now }: RowLookProps) {
  if (offline)
    return (
      <span title="Not connected" data-mark="offline">
        <CloudOff aria-hidden className="size-3.5" />
      </span>
    );
  if (section === "needs-you" || section === "sessions") {
    if (waiting && !session.request)
      return <Dot look="asks" title={waitingText(session, waiting)} />;
    if (session.request)
      return (
        <Dot look="asks" title={waiting ? waitingText(session, waiting) : stateText(session)} />
      );
    if (session.state === "working" || session.hold)
      return <Dot look="working" title={stateText(session)} />;
    if (session.unread) return <Dot look="unread" title="New" />;
  }
  return <span className="text-meta text-muted">{rowTime(session, section, now)}</span>;
}

function PullRequests({ session }: { session: Session }) {
  const mark = pullRequestMark(session);
  if (!mark) return null;
  return (
    <span
      title={mark.description}
      className={cx("inline-flex shrink-0 items-center gap-0.5 text-meta", mark.color)}
    >
      <mark.Icon aria-hidden data-icon={mark.icon} className="size-3.5" />
      {mark.count}
    </span>
  );
}

const maxEarlier = 3;

/** The present agent, with the ones before it tucked behind: the longest gone farthest away. */
export function Agents({ session }: { session: Session }) {
  const earlier = (session.earlierAgents ?? []).slice(0, maxEarlier).reverse();
  return (
    <span className="ms-auto flex shrink-0 items-center" title={session.agentName}>
      {earlier.map(({ id }) => (
        <span key={id} data-earlier-agent={id} className="-me-0.5 opacity-50 grayscale">
          <AgentMark agent={id} size="size-3" />
        </span>
      ))}
      <span data-agent={session.agent} className="relative flex">
        <AgentMark agent={session.agent} size="size-3.5" />
      </span>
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
  "flex w-full min-w-0 flex-col gap-0.5 rounded-(--sidebar-radius) px-(--sidebar-pad) py-1.75 text-left transition-colors outline-offset-[-2px]";
function rowLook(current: boolean, selected = false) {
  if (selected) return "bg-accent-soft shadow-[inset_0_0_0_1px_var(--accent-border)]";
  return current ? "bg-chosen shadow-[0_1px_5px_rgb(0_0_0/0.08)]" : "group-hover/card:bg-hover";
}

interface RowLookProps {
  session: Session;
  project: string;
  section: Section;
  now: number;
  current: boolean;
  /** Its computer is not connected, so what it shows is the last known. */
  offline: boolean;
  waiting?: SummaryKind | undefined;
}

function TitleLine(props: RowLookProps & { children: ReactNode }) {
  const { session, children } = props;
  return (
    <span className="flex h-5 w-full items-center gap-1.5">
      {children}
      {session.pinnedAt !== null && (
        <svg
          data-pinned
          aria-hidden
          className="size-(--sidebar-glyph) shrink-0 fill-current text-muted"
          viewBox="0 0 24 24"
        >
          <path d="M6 2h12v3l-2 1v6l3 3v1H5v-1l3-3V6L6 5zM11 16h2v5l-1 2-1-2z" />
        </svg>
      )}
      <span className="row-marks flex shrink-0 items-center gap-1.5">
        <PullRequests session={session} />
        <StateMark {...props} />
      </span>
    </span>
  );
}

const sentenceTones: Record<Sentence["tone"], string> = {
  asks: "text-appr-badge-fg",
  failed: "text-error",
  quiet: "text-muted",
};

function SentenceLine({
  session,
  project,
  waiting,
  current,
  grouped,
}: RowLookProps & { grouped: boolean }) {
  const { text, tone } = sentenceOf(session, waiting);
  return (
    <span className="flex h-4.5 w-full items-center gap-1.75 text-small">
      {!grouped && (
        <ProjectIcon
          project={session.project}
          name={project}
          quiet
          awake={current || tone === "asks"}
        />
      )}
      <span data-sentence className={cx("min-w-0 flex-1 truncate", sentenceTones[tone])}>
        <bdi>
          <Revealed text={text} />
        </bdi>
      </span>
      <Agents session={session} />
    </span>
  );
}

export interface SessionRowProps {
  subagents?:
    | {
        open: boolean;
        elsewhere: boolean;
        /** How many of them run. */
        count: number;
        /** How many there are, whatever they do. */
        total: number;
        waiting: SummaryKind | undefined;
      }
    | undefined;
  machine?: SourceMachine;
  /** What was looked up for its card, once it was shown. */
  facts?: SessionFacts | undefined;
  /** The worktree it works in, which may be that of the session above it. */
  worktree: Session["worktree"];
  session: Session;
  project: string;
  /** The rows around it are of the same project, which their heading names. */
  grouped?: boolean;
  /** One line, as for a session below another one. */
  compact?: boolean;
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

/** Whether its computer cannot be reached. One that has just connected and still syncs can be. */
function isOffline(machine: SourceMachine | undefined) {
  if (!machine || directorySummary(machine).tone === "connected") return false;
  const { active, connection } = machine;
  return !(
    active &&
    connection.source === "server" &&
    connection.state.state === "connected" &&
    !connection.tooOld
  );
}

function useDescription({
  session,
  machine,
  facts,
  worktree,
  subagents,
}: Pick<SessionRowProps, "session" | "machine" | "facts" | "worktree" | "subagents">) {
  const launcher = useOrigin(session.parent ? null : session.startedBy, session.project);
  const started = useIssueLink(session);
  const issues = session.links?.issues ?? 0;
  const branch = worktree?.branch ?? facts?.branch;
  const model = facts?.model ?? session.model;
  return [
    session.line && plainText(session.line.text),
    pullRequestLook(session)?.description,
    issues > 0 && `${issues} ${issues === 1 ? "issue" : "issues"}`,
    !session.links && started && `issue ${started.number}, ${started.state}`,
    branch && `${worktree ? "Worktree" : "Branch"} · ${plainText(branch)}`,
    model && `Model ${plainText(model)}`,
    session.earlierAgents?.length &&
      `Before: ${session.earlierAgents.map(({ name }) => plainText(name)).join(", ")}`,
    launcher && `Started by ${launcher.name}`,
    subagents && `${subagents.total} ${subagents.total === 1 ? "subagent" : "subagents"}`,
    subagents && !subagents.open && subagents.count > 0 && `${subagents.count} subagents running`,
    subagents?.waiting && waitingText(session, subagents.waiting),
    machine && machineDescription(machine),
    ...(facts?.links ?? []).map(({ number, title }) => `#${number} ${plainText(title)}`),
  ]
    .filter(Boolean)
    .join(", ");
}

export function SessionRow({
  subagents,
  machine,
  facts,
  worktree,
  session,
  project,
  grouped = false,
  compact = false,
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
  const description = useDescription({ session, machine, facts, worktree, subagents });
  const offline = isOffline(machine);
  const waiting = subagents?.waiting;
  const look = { session, project, section, now, current, offline, waiting };
  const stands = session.unread || !!session.request || !!waiting;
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
  return (
    <button
      type="button"
      data-row-id={session.id}
      aria-label={rowName(session, project) + (selected ? ", selected" : "")}
      aria-describedby={description ? descriptionId : undefined}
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
        offline && "text-muted [&_*]:text-muted [&_img]:grayscale",
      )}
    >
      <TitleLine {...look}>
        <span
          className={cx(
            "min-w-0 flex-1 truncate text-ui",
            stands && "font-semibold",
            session.title ? "text-primary" : "text-muted",
          )}
        >
          <TitleText title={session.title} />
        </span>
        {subagents?.open && subagents.elsewhere && (
          <span className="text-meta text-muted">In other lists</span>
        )}
        {subagents && !subagents.open && subagents.count > 0 && (
          <Badge className="shrink-0">
            <span role="img" aria-label={`${subagents.count} subagents running`}>
              {subagents.count}
            </span>
          </Badge>
        )}
      </TitleLine>
      {!compact && <SentenceLine {...look} grouped={grouped} />}
      {description && (
        <span id={descriptionId} className="sr-only">
          {description}
        </span>
      )}
    </button>
  );
}

/** Enter or leaving the field saves, Escape cancels. */
export function RenamingRow({
  subagents,
  machine,
  session,
  project,
  grouped = false,
  compact = false,
  section,
  now,
  current,
  onSave,
  onCancel,
}: Omit<
  SessionRowProps,
  "tabbable" | "selected" | "facts" | "worktree" | "onOpen" | "onSelect" | "onContextMenu" | "keys"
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
  const look = {
    session,
    project,
    section,
    now,
    current,
    offline: isOffline(machine),
    waiting: subagents?.waiting,
  };
  return (
    <div data-row-id={session.id} className={cx(rowBase, rowLook(current))}>
      <TitleLine {...look}>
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
          className="-my-px h-5 min-w-0 flex-1 rounded-mark border border-line-strong bg-control px-1 text-ui font-medium text-primary outline-none"
        />
      </TitleLine>
      {!compact && <SentenceLine {...look} grouped={grouped} />}
    </div>
  );
}
