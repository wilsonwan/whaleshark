import { ChevronRight } from "lucide-react";
import { memo, useRef, useState } from "react";
import type { SourceMachine } from "./data";
import { cx } from "../ui/classes";
import type { waitingBelow } from "./arrangement";
import type { Section, Session } from "./model";
import { usePlaceCap } from "./place-caps";
import type { SessionFacts } from "./session-facts";
import type { QuickAction, SelectKey } from "./selection";
import type { usePinMoves } from "./PinMoves";
import { SessionActions } from "./SessionActions";
import type { SnoozeUntil } from "./snooze-times";
import { RenamingRow, SessionRow } from "./SessionRow";

const firstIndent = 22;
const levelIndent = 14;

/** How far a row is set in below the sessions above it, in pixels. */
export const indentOf = (depth: number) =>
  depth === 0 ? 0 : firstIndent + (depth - 1) * levelIndent;

export type RowList = "sessions" | "earlier" | "snoozed" | "archived";

export interface RowHandlers {
  startPinDrag: ReturnType<typeof usePinMoves>["start"];
  pinDestination: ReturnType<typeof usePinMoves>["destination"];
  focus: (session: Session, element: HTMLElement) => void;
  blur: (element: HTMLElement, next: EventTarget | null) => void;
  toggle: (session: Session, open: boolean, next: boolean) => void;
  suggest: (session: Session) => void;
  pin: (session: Session) => void;
  snooze: (session: Session, section: Section, until: SnoozeUntil) => void;
  quick: (session: Session, section: Section, action: QuickAction) => void;
  open: (session: Session, onShown?: () => void) => void;
  canDrop: (session: Session, items: DataTransferItemList) => boolean | Promise<boolean>;
  drop: (session: Session, files: File[]) => void;
  select: (session: Session, how: SelectKey) => void;
  contextMenu: (session: Session, section: Section, point: { x: number; y: number }) => void;
  navigate: (session: Session, key: string) => void;
  rename: (session: Session, section: Section) => void;
  menuKey: (session: Session, section: Section, row: HTMLElement) => void;
  toggleSelected: (session: Session) => void;
  extendSelection: (session: Session, key: string) => void;
  selectAll: (list: RowList) => void;
  clearSelection: () => boolean;
  saveRename: (
    session: Session,
    section: Section,
    text: string,
    expected: string,
  ) => Promise<boolean>;
  cancelRename: (session: Session) => void;
}

export interface ListedRowProps {
  list: RowList;
  session: Session;
  label: string;
  depth: number;
  expandable: boolean;
  open: boolean;
  elsewhere: boolean;
  running: number;
  below: number;
  waiting: ReturnType<typeof waitingBelow>;
  section: Section;
  project: string;
  machine: SourceMachine | undefined;
  facts: SessionFacts | undefined;
  worktree: Session["worktree"];
  showComputer: boolean;
  showFolder: boolean;
  now: number;
  current: boolean;
  selected: boolean;
  tabbable: boolean;
  renaming: boolean;
  actions: boolean;
  busy: boolean;
  canArchive: boolean;
  preview?: QuickAction;
  canDragPin: boolean;
  pinTarget: boolean;
  pinLine?: { after: boolean };
  pinning: boolean;
  folderDrag?: ((event: React.DragEvent<HTMLLIElement>, session: Session) => void) | undefined;
  handlers: RowHandlers;
}

export const ListedRow = memo(function ListedRow({
  list,
  session,
  label,
  depth,
  expandable,
  open,
  elsewhere,
  running,
  below,
  waiting,
  section,
  project,
  machine,
  facts,
  worktree,
  showComputer,
  showFolder,
  now,
  current,
  selected,
  tabbable,
  renaming,
  actions,
  busy,
  canArchive,
  preview,
  folderDrag,
  handlers,
  canDragPin,
  pinTarget,
  pinLine: line,
  pinning,
}: ListedRowProps) {
  const [dragging, setDragging] = useState(false);
  const checking = useRef<Promise<boolean> | null>(null);
  const place = usePlaceCap(list === "sessions" && depth === 0 ? session.id : null);
  const toggle = (next: boolean) => handlers.toggle(session, open, next);
  const common = {
    machine,
    sidebar: true,
    showComputer,
    showFolder,
    compact: depth > 0,
    place,
    session,
    project,
    section,
    now,
    current,
    subagents: expandable ? { open, elsewhere, count: running, total: below, waiting } : undefined,
  };
  return (
    <li
      style={{ paddingInlineStart: indentOf(depth) }}
      onDragStart={(event) => folderDrag?.(event, session)}
      data-session={session.id}
      data-card={session.id}
      className={cx(
        "session-item relative flex min-w-0 items-center",
        pinTarget && "bg-accent-soft",
      )}
      data-row-item=""
      onDragOver={(event) => {
        if (!event.dataTransfer?.types?.includes("Files"))
          return handlers.pinDestination(session.id)?.onDragOver(event);
        if (checking.current) return;
        const allowed = handlers.canDrop(session, event.dataTransfer.items);
        if (typeof allowed === "boolean") return setDragging(allowed);
        checking.current = allowed;
        void allowed.then((accepts) => {
          if (checking.current !== allowed) return;
          checking.current = null;
          setDragging(accepts);
        });
      }}
      onDragLeave={(event) => {
        handlers.pinDestination(session.id)?.onDragLeave(event);
        if (
          event.relatedTarget instanceof Node &&
          event.currentTarget.contains(event.relatedTarget)
        )
          return;
        checking.current = null;
        setDragging(false);
      }}
      onDrop={(event) => {
        checking.current = null;
        setDragging(false);
        if (event.defaultPrevented) return;
        if (!event.dataTransfer?.files?.length)
          return handlers.pinDestination(session.id)?.onDrop(event);
        event.preventDefault();
        handlers.drop(session, Array.from(event.dataTransfer.files));
      }}
      onFocus={(event) => handlers.focus(session, event.target)}
      onBlur={(event) => handlers.blur(event.target, event.relatedTarget)}
    >
      {line && (
        <span
          data-pin-insertion={line.after ? "after" : "before"}
          className={cx(
            "pointer-events-none absolute inset-x-0 z-10 h-0.5 bg-accent",
            line.after ? "bottom-0" : "top-0",
          )}
        >
          {pinning && (
            <span className="absolute right-0 -translate-y-1/2 rounded-row bg-accent-soft px-2 text-small text-accent">
              Drop to pin
            </span>
          )}
        </span>
      )}
      {folderDrag && (
        <span
          data-session-drag=""
          aria-hidden
          className="floating-layer pointer-events-none fixed -left-[10000px] max-w-64 truncate rounded-card px-3 py-2 text-ui"
        >
          {label}
        </span>
      )}
      {Array.from({ length: depth }, (_, level) => (
        <span
          key={level}
          aria-hidden
          data-family-line
          style={{ insetInlineStart: `calc(var(--sidebar-pad) + ${indentOf(level) + 6}px)` }}
          className="absolute -top-0.5 bottom-0 w-px bg-line-strong/60"
        />
      ))}
      {expandable && !renaming && (
        <button
          type="button"
          aria-label={`${open ? "Hide" : "Show"} subagents of ${label}`}
          aria-expanded={open}
          onClick={() => toggle(!open)}
          style={{ insetInlineStart: `calc(var(--sidebar-pad) + ${indentOf(depth)}px - 4px)` }}
          className="absolute top-0 z-1 grid size-6 place-items-center rounded-mark text-muted transition-colors outline-offset-[-2px] hover:bg-fill-strong hover:text-primary"
        >
          <ChevronRight aria-hidden className={cx("size-3.5", open && "rotate-90")} />
        </button>
      )}
      <SessionActions
        session={session}
        enabled={actions}
        active={current}
        busy={busy}
        canArchive={canArchive}
        section={section}
        preview={preview}
        pin={() => handlers.pin(session)}
        snooze={(until) => handlers.snooze(session, section, until)}
        quick={(action) => handlers.quick(session, section, action)}
      >
        {renaming ? (
          <RenamingRow
            {...common}
            onSave={(text, expected) => handlers.saveRename(session, section, text, expected)}
            onCancel={() => handlers.cancelRename(session)}
          />
        ) : (
          <SessionRow
            {...common}
            facts={facts}
            worktree={worktree}
            selected={selected}
            preview={preview !== undefined}
            dragging={dragging}
            {...(!busy &&
              canDragPin && {
                startPinDrag: (event: React.DragEvent<HTMLButtonElement>) =>
                  handlers.startPinDrag(session.id, event),
              })}
            draggable={!!folderDrag}
            tabbable={tabbable}
            onOpen={() => handlers.open(session)}
            onRequest={handlers.open}
            onSelect={(how) => handlers.select(session, how)}
            onContextMenu={(point) => handlers.contextMenu(session, section, point)}
            keys={{
              ...(expandable && { onExpand: toggle }),
              onNavigate: (key) => handlers.navigate(session, key),
              onRename: () => handlers.rename(session, section),
              onMenuKey: (row) => handlers.menuKey(session, section, row),
              onToggleSelected: () => handlers.toggleSelected(session),
              onExtendSelection: (key) => handlers.extendSelection(session, key),
              onSelectAll: () => handlers.selectAll(list),
              onClearSelection: () => handlers.clearSelection(),
            }}
          />
        )}
      </SessionActions>
    </li>
  );
});
