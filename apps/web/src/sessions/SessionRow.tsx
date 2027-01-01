import { Bot, CloudOff, Terminal as TerminalIcon } from "lucide-react";
import { useId, type KeyboardEvent, type ReactNode } from "react";
import { AgentMark } from "../agent-line";
import { directorySummary, machineDescription } from "../connection";
import { plainText } from "../git/paths";
import { useWatched, WatchedMark } from "../guests";
import { ProjectIcon } from "../projects";
import { cx, openInSidebar } from "../ui/classes";
import { KeyHint } from "../ui/KeyHint";
import { Revealed } from "../ui/Revealed";
import type { SourceMachine } from "./data";
import { useFolderRecovery } from "./folder-recovery";
import { useIssueLink } from "./issue-link";
import { ArchiveExemption, rowSentence, stateText, TitleText, type Sentence } from "./look";
import { TitleField } from "./TitleField";
import { isBack, type Section, type Session } from "./model";
import { useOrigin } from "./Origin";
import { pullRequestLook, pullRequestMark } from "./pull-request-look";
import type { SelectKey } from "./selection";
import type { SessionFacts } from "./session-facts";
import { requestText, rowTime, StateMark, type Waiting, waitingText } from "./StateMark";
import { newSessionTitle } from "./title";
import { terminalWorking } from "./terminal-activity";

function comparisonLabel({ comparison }: Session) {
  return (
    comparison &&
    ["Compare " + comparison.id.slice(0, 8), comparison.agent + " / " + comparison.model].join(
      " · ",
    )
  );
}

export function rowName(session: Session, project: string): string {
  return [
    session.title || newSessionTitle,
    project,
    session.agentName,
    comparisonLabel(session),
    stateText(session),
    session.hold && `working in the background: ${session.hold.reason}`,
    session.unread && (isBack(session) ? "back from snooze" : "unread"),
    session.pinnedAt !== null && "pinned",
    session.neverAutoArchive && "never archive automatically",
  ]
    .filter(Boolean)
    .join(", ");
}

function PullRequests({ session, sidebar }: { session: Session; sidebar: boolean }) {
  const mark = pullRequestMark(session);
  if (!mark) return null;
  return (
    <span
      title={mark.description}
      className={cx("inline-flex shrink-0 items-center gap-0.5 text-meta", mark.color)}
    >
      <mark.Icon aria-hidden data-icon={mark.icon} className="size-3.5" />
      {!sidebar && mark.count}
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
  "flex w-full min-w-0 flex-col rounded-(--sidebar-radius) px-(--sidebar-pad) py-1 text-left transition-colors outline-offset-[-2px]";
function rowLook(current: boolean, selected = false) {
  if (selected) return "bg-accent-soft shadow-[inset_0_0_0_1px_var(--accent-border)]";
  return current ? openInSidebar : "group-hover/card:bg-hover";
}

interface RowLookProps {
  session: Session;
  sidebar?: boolean;
  section: Section;
  now: number;
  /** The name of its computer while that is not connected, so what it shows is the last known. */
  away: string | null;
  on?: string | undefined;
  /** The name of its folder, where nothing else on the screen says which one it is. */
  folder?: string | undefined;
  waiting?: Waiting | undefined;
  place?: string | undefined;
}

function PlaceCap({ children }: { children: string }) {
  return (
    <span
      aria-hidden
      data-place
      className="pointer-events-none absolute end-0 top-1/2 z-2 flex -translate-y-1/2"
    >
      <KeyHint className="min-w-5 justify-center">{children}</KeyHint>
    </span>
  );
}

function Computer({ name, away }: { name: string; away: boolean }) {
  return (
    <span
      title={away ? `${name} is not connected` : `Works on ${name}`}
      data-computer={away ? "away" : "connected"}
      className="flex min-w-0 max-w-1/3 shrink items-center gap-1 text-meta text-muted"
    >
      {away && <CloudOff aria-hidden className="size-3.5 shrink-0" />}
      <span className="truncate">
        <Revealed text={name} />
      </span>
    </span>
  );
}

export function PinMark() {
  return (
    <svg
      data-pinned
      aria-hidden
      className="size-(--sidebar-glyph) shrink-0 fill-current text-muted"
      viewBox="0 0 24 24"
    >
      <path d="M6 2h12v3l-2 1v6l3 3v1H5v-1l3-3V6L6 5zM11 16h2v5l-1 2-1-2z" />
    </svg>
  );
}

function TitleLine(props: RowLookProps & { children: ReactNode }) {
  const { session, away, on, place, children } = props;
  const computer = away ?? on;
  return (
    <span className="flex h-5 w-full items-center gap-1.5">
      {children}
      {!props.sidebar && session.pinnedAt !== null && <PinMark />}
      {session.neverAutoArchive && <ArchiveExemption />}
      {computer !== undefined && <Computer name={computer} away={away !== null} />}
      <span className="row-marks flex shrink-0 items-center gap-1.5 empty:hidden">
        {!away && session.terminals?.some(terminalWorking) && (
          <span
            title="Terminal command running"
            role="img"
            aria-label="Terminal command running"
            className="text-working"
          >
            <TerminalIcon aria-hidden className="size-3.5" />
          </span>
        )}
        {!props.sidebar && <WatchedMark session={session.id} />}
        <PullRequests session={session} sidebar={!!props.sidebar} />
      </span>
      <span
        className={cx(
          "relative flex min-w-3.5 shrink-0 justify-end",
          place && "[&>[data-mark]]:invisible",
        )}
      >
        <StateMark {...props} />
        {place && <PlaceCap>{place}</PlaceCap>}
      </span>
    </span>
  );
}

const sentenceTones: Record<Sentence["tone"], string> = {
  asks: "text-appr-badge-fg",
  failed: "text-error",
  quiet: "text-muted",
};

function SentenceLine({ session, sidebar, folder }: RowLookProps) {
  const { text, tone } = rowSentence(session);
  return (
    <span className="flex h-4.5 w-full items-center gap-1.75 text-small">
      {folder !== undefined && (
        <ProjectIcon
          own
          project={session.project}
          name={folder}
          size="size-3.5"
          quiet={tone === "quiet"}
        />
      )}
      <span data-sentence className={cx("min-w-0 flex-1 truncate", sentenceTones[tone])}>
        <bdi>
          <Revealed text={text} />
        </bdi>
      </span>
      {!sidebar && <Agents session={session} />}
    </span>
  );
}

function SubagentRequest({ waiting }: { waiting: Waiting }) {
  return (
    <>
      <Bot aria-hidden className="size-3.5 shrink-0" />
      <bdi className="truncate">
        <Revealed text={requestText(waiting)} />
      </bdi>
      {waiting.more > 0 && <span className="shrink-0 text-meta">+{waiting.more}</span>}
    </>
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
        waiting: Waiting | undefined;
      }
    | undefined;
  machine?: SourceMachine;
  /** What was looked up for its card, once it was shown. */
  facts?: SessionFacts | undefined;
  /** The worktree it works in, which may be that of the session above it. */
  worktree: Session["worktree"];
  session: Session;
  project: string;
  sidebar?: boolean;
  showComputer?: boolean;
  showFolder?: boolean;
  onRequest?: (session: Session) => void;
  /** One line unless the session or a subagent has a request. */
  compact?: boolean;
  /** The key that opens it, while the keys that go with it are held. */
  place?: string | undefined;
  section: Section;
  now: number;
  current: boolean;
  /** One of the sessions chosen to act on together. */
  selected?: boolean;
  preview?: boolean;
  dragging?: boolean;
  startPinDrag?: React.DragEventHandler<HTMLButtonElement>;
  draggable?: boolean;
  /** The one row of the lists in the tab order. */
  tabbable: boolean;
  onOpen: () => void;
  onSelect: (how: SelectKey) => void;
  onContextMenu: (point: { x: number; y: number }) => void;
  keys: RowKeys;
}

/** Its computer when that cannot be reached. One that just connected and still syncs can be. */
function awayFrom(machine: SourceMachine | undefined) {
  if (!machine || directorySummary(machine).tone === "connected") return null;
  const { active, connection } = machine;
  const reached =
    active &&
    connection.source === "server" &&
    connection.state.state === "connected" &&
    !connection.tooOld;
  return reached ? null : machine.name;
}

function useDescription({
  session,
  section,
  now,
  machine,
  facts,
  worktree,
  subagents,
}: Pick<
  SessionRowProps,
  "session" | "section" | "now" | "machine" | "facts" | "worktree" | "subagents"
>) {
  const watched = useWatched(session.id);
  const launcher = useOrigin(session.parent ? null : session.startedBy, session.project);
  const started = useIssueLink(session);
  const issues = session.links?.issues ?? 0;
  const branch = worktree?.branch ?? facts?.branch;
  const model = facts?.model ?? session.model;
  return [
    watched && "A guest watches now",
    section === "snoozed" && rowTime(session, section, now),
    session.line && plainText(rowSentence(session).text),
    pullRequestLook(session)?.description,
    issues > 0 && `${issues} ${issues === 1 ? "issue" : "issues"}`,
    !session.links && started && `issue ${started.number}, ${started.state}`,
    branch && `${worktree ? "Worktree" : "Branch"} · ${plainText(branch)}`,
    model && `Model ${plainText(model)}`,
    session.earlierAgents?.length &&
      `Before: ${session.earlierAgents.map(({ name }) => plainText(name)).join(", ")}`,
    launcher && `Started by ${launcher.name}`,
    subagents && `${subagents.total} ${subagents.total === 1 ? "subagent" : "subagents"}`,
    subagents && subagents.count > 0 && `${subagents.count} subagents running`,
    subagents?.open && subagents.elsewhere && "In other lists",
    subagents?.waiting && `${waitingText(subagents.waiting)}. This session: ${stateText(session)}`,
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
  sidebar = false,
  showComputer = false,
  showFolder = false,
  compact = false,
  place,
  section,
  now,
  current,
  selected = false,
  preview = false,
  dragging = false,
  startPinDrag,
  draggable,
  tabbable,
  onOpen,
  onRequest,
  onSelect,
  onContextMenu,
  keys,
}: SessionRowProps) {
  const { state: recovery } = useFolderRecovery(session);
  const missing = recovery?.phase === "missing";
  const descriptionId = useId();
  const timeId = useId();
  const showTimeInCard = sidebar && (section === "sessions" || section === "needs-you");
  const description = useDescription({
    session,
    section,
    now,
    machine,
    facts,
    worktree,
    subagents,
  });
  const away = awayFrom(machine);
  const waiting = subagents?.waiting;
  const on = showComputer ? machine?.name : undefined;
  const folder = showFolder ? project : undefined;
  const look = { session, sidebar, section, now, away, on, folder, waiting, place };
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
  const onKeyUp = (event: KeyboardEvent<HTMLButtonElement>) => {
    // Space presses a button when it is released.
    if (event.key === " " && (event.ctrlKey || event.metaKey)) event.preventDefault();
  };
  const activate = (event: React.MouseEvent<HTMLButtonElement>, request?: Waiting) => {
    if (event.shiftKey) onSelect("range");
    else if (event.ctrlKey || event.metaKey) onSelect("toggle");
    else if (request) onRequest?.(request.first);
    else onOpen();
  };
  const contextMenu = (event: React.MouseEvent<HTMLButtonElement>) => {
    event.preventDefault();
    onContextMenu({ x: event.clientX, y: event.clientY });
  };
  return (
    <>
      <button
        type="button"
        data-row-id={session.id}
        draggable={draggable || startPinDrag ? true : undefined}
        onDragStart={startPinDrag}
        aria-label={
          rowName(session, project) +
          (missing ? ", Folder missing" : "") +
          (selected ? ", selected" : "")
        }
        aria-details={showTimeInCard ? timeId : undefined}
        aria-describedby={description ? descriptionId : undefined}
        aria-current={current ? "page" : undefined}
        tabIndex={tabbable ? 0 : -1}
        onClick={(event) => activate(event)}
        onKeyDown={onKeyDown}
        onKeyUp={onKeyUp}
        onContextMenu={contextMenu}
        className={cx(
          rowBase,
          !sidebar && "gap-0.5 py-1.75",
          waiting && "min-h-12",
          waiting && session.request && "pb-6",
          dragging ? "bg-accent-soft" : rowLook(current, selected || preview),
          "cursor-default select-none",
        )}
      >
        <TitleLine {...look}>
          <span className="flex min-w-0 flex-1">
            <span
              className={cx(
                "session-title min-w-0 truncate text-ui",
                subagents && "ms-5",
                stands && "font-semibold",
                session.title ? "text-primary" : "text-muted",
              )}
            >
              <TitleText title={session.title} />
            </span>
          </span>
        </TitleLine>
        {session.comparison && (
          <span className="text-meta wrap-anywhere text-muted">
            <Revealed text={comparisonLabel(session)!} />
          </span>
        )}
        {missing ? (
          <span data-sentence className="truncate text-small text-error">
            Folder missing
          </span>
        ) : dragging && (!compact || waiting || session.request) ? (
          <span className="flex h-4.5 items-center text-small text-accent">Drop to attach</span>
        ) : (
          ((!compact && !waiting) || session.request) && <SentenceLine {...look} />
        )}
        {subagents?.open && subagents.elsewhere && (
          <span className="text-meta text-muted">In other lists</span>
        )}
        {showTimeInCard && (
          <span className="sr-only" id={timeId}>
            {rowTime(session, section, now)}
          </span>
        )}
        {description && (
          <span id={descriptionId} className="sr-only">
            {description}
          </span>
        )}
      </button>
      {waiting && !dragging && (
        <button
          type="button"
          aria-label={waitingText(waiting)}
          onKeyDown={onKeyDown}
          onContextMenu={contextMenu}
          className="absolute inset-x-(--sidebar-pad) bottom-0 flex h-6 items-center gap-1 rounded-row text-small text-appr-badge-fg hover:underline"
          onKeyUp={onKeyUp}
          onClick={(event) => activate(event, waiting)}
        >
          <SubagentRequest waiting={waiting} />
        </button>
      )}
    </>
  );
}

export function RenamingRow({
  subagents,
  machine,
  session,
  sidebar = false,
  showComputer = false,
  compact = false,
  place,
  section,
  now,
  current,
  onSave,
  onCancel,
}: Omit<
  SessionRowProps,
  "tabbable" | "selected" | "facts" | "worktree" | "onOpen" | "onSelect" | "onContextMenu" | "keys"
> & {
  onSave: (text: string, expected: string) => Promise<boolean>;
  onCancel: () => void;
}) {
  const waiting = subagents?.waiting;
  const look = {
    session,
    sidebar,
    section,
    now,
    away: awayFrom(machine),
    on: showComputer ? machine?.name : undefined,
    waiting,
    place,
  };
  return (
    <div data-row-id={session.id} className={cx(rowBase, waiting && "min-h-12", rowLook(current))}>
      <TitleLine {...look}>
        <TitleField id={session.id} title={session.title} onSave={onSave} onClose={onCancel} />
      </TitleLine>
      {session.comparison && (
        <span className="text-meta wrap-anywhere text-muted">
          <Revealed text={comparisonLabel(session)!} />
        </span>
      )}
      {((!compact && !waiting) || session.request) && <SentenceLine {...look} />}
      {waiting && (
        <span className="flex h-5 w-full items-center gap-1 text-small text-appr-badge-fg">
          <SubagentRequest waiting={waiting} />
        </span>
      )}
    </div>
  );
}
