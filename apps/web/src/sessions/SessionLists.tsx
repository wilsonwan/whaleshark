import { Collapsible } from "@base-ui/react/collapsible";
import { ChevronRight } from "lucide-react";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { currentView, useHistory } from "../history/history";
import { toggleDrawer, useLayout, type Drawer } from "../layout/layout";
import { SessionActions } from "./SessionActions";
import { ProjectBranch } from "./ProjectBranch";
import { useSidebarGrouping } from "./sidebar-grouping";
import { ready } from "./merged-source";
import { Button } from "../ui/Button";
import { cx } from "../ui/classes";
import { cut } from "../ui/cut";
import { FilterNotice } from "../machines/filter";
import { AnchoredMenu } from "../ui/Menu";
import { ScrollArea } from "../ui/ScrollArea";
import { useSessionActions } from "../worktrees/SessionWorktree";
import { families, runningBelow, treeLines, sessionTitle } from "./subagents";
import { Dialog } from "../ui/Dialog";
import { ActionNotice } from "./ActionNotice";
import {
  actionState,
  noArchived,
  useSource,
  useSourceState,
  type ArchivedList,
  type SessionSource,
} from "./data";
import { arrange, orders, folderOwner, sectionOf, type Section, type Session } from "./model";
import { openSession } from "./open";
import { RowMenuItems } from "./RowMenu";
import { applicable, countSessions, rowsBetween, type SelectionAction } from "./selection";
import { SelectionBar, SelectionMenuItems } from "./SelectionActions";
import { RenamingRow, SessionRow } from "./SessionRow";
import { asksFirst } from "../settings/confirmations";

const minute = 60_000;
const levelIndent = 14;
const listInset = 8;

export function useMinuteClock() {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), minute);
    return () => clearInterval(timer);
  }, []);
  return now;
}

type Anchor = Element | { getBoundingClientRect: () => DOMRect };

interface MenuState {
  source: SessionSource;
  connection: ReturnType<SessionSource["getConnection"]>;
  id: string;
  section: Section;
  session: Session;
  anchor: Anchor;
  index: number;
  open: boolean;
  renaming: boolean;
}

interface RenameState {
  id: string;
  section: Section;
}

/** A session that needs the user stays in the list of sessions. */
const listOf = (section: Section | null) => (section === "needs-you" ? "sessions" : section);

const drawerLabels: Record<Drawer, string> = { snoozed: "Snoozed", archived: "Archived" };

function pointAnchor(x: number, y: number): Anchor {
  return { getBoundingClientRect: () => new DOMRect(x, y, 0, 0) };
}

function DrawerPart({
  drawer,
  count,
  open,
  onOpen,
  listRef,
  children,
}: {
  drawer: Drawer;
  count: number | null;
  open: boolean;
  onOpen?: () => void;
  listRef?: React.Ref<HTMLUListElement>;
  children: ReactNode;
}) {
  const label = drawerLabels[drawer];
  return (
    <Collapsible.Root
      open={open}
      onOpenChange={(next) => {
        toggleDrawer(drawer);
        if (next) onOpen?.();
      }}
    >
      <Collapsible.Trigger
        className={cx(
          "flex h-8 w-full items-center gap-2 rounded-md px-2.5 text-ui text-muted",
          "transition-colors select-none hover:bg-hover hover:text-primary",
        )}
      >
        <span className="min-w-0 flex-1 truncate text-left">{label}</span>
        {count !== null ? <span className="text-meta text-subtle">{count}</span> : null}
        <ChevronRight
          aria-hidden
          className={cx(
            "size-3.5 shrink-0 stroke-[1.75] transition-transform duration-(--motion-panel)",
            open && "rotate-90",
          )}
        />
      </Collapsible.Trigger>
      <Collapsible.Panel
        className={cx(
          "h-(--collapsible-panel-height) overflow-hidden",
          "transition-[height] duration-(--motion-panel) ease-out",
          "data-ending-style:h-0 data-starting-style:h-0",
        )}
      >
        <ScrollArea className="-mx-2 max-h-[50cqh]">
          <ul
            ref={listRef}
            aria-label={label}
            className="flex flex-col gap-0.5 px-2 py-0.5 [contain:inline-size]"
          >
            {children}
          </ul>
        </ScrollArea>
      </Collapsible.Panel>
    </Collapsible.Root>
  );
}

const noSelection: ReadonlySet<string> = new Set();

function undoText(action: "archive" | "snooze", count: number, left: number) {
  const what = action === "archive" ? "archived" : "snoozed";
  const done = count === 1 ? `Session ${what}` : `${countSessions(count)} ${what}`;
  return left ? `${done}, ${left} left as ${left === 1 ? "it was" : "they were"}` : done;
}

function archiveQuestion(
  going: ReadonlyArray<{ session: Session; live: ReturnType<typeof families> }>,
) {
  const along = new Set(
    going.flatMap(({ session, live }) =>
      (live.descendants.get(session.id) ?? []).flatMap((row) =>
        row.archivedAt === null ? [row.id] : [],
      ),
    ),
  );
  const only = going.length === 1 ? going[0]!.session : undefined;
  const lost = going.some(({ session, live }) => live.unresolved.has(session.machine));
  return {
    title: only
      ? "Archive this session and its subagents?"
      : "Archive these sessions and their subagents?",
    description: `Archiving ${only ? sessionTitle(only) : countSessions(going.length)} also archives all ${only ? "its" : "their"} unarchived subagents. Known unarchived subagents: ${along.size}.${lost ? " Some parent sessions could not be found." : ""}`,
  };
}

function ParentReference({ id, source }: { id: string; source: SessionSource }) {
  useEffect(() => source.showReference(id), [source, id]);
  return null;
}

function ArchivedEnd({ archived, onRetry }: { archived: ArchivedList; onRetry: () => void }) {
  if (archived.loading) return <li className="px-2.5 py-1.5 text-muted">Loading…</li>;
  return (
    <>
      {archived.full && (
        <li className="px-2.5 py-1.5 text-small text-muted">
          Older archived sessions are not listed here. Use Search to find them.
        </li>
      )}
      {archived.failure && (
        <li className="flex min-w-0 items-center gap-2 py-1 pr-1 pl-2.5">
          <span className="min-w-0 flex-1 text-small text-muted [overflow-wrap:anywhere]">
            {cut(archived.failure.message, 300)}
          </span>
          <Button onClick={onRetry}>Try again</Button>
        </li>
      )}
    </>
  );
}

function useArchivedPages(
  load: () => void,
  archived: ArchivedList,
  open: boolean,
  list: React.RefObject<HTMLUListElement | null>,
  lastRow: string | undefined,
) {
  const blocked = !!archived.failure && !archived.incomplete;
  useEffect(() => {
    if (
      open &&
      (!archived.loaded || (archived.more && !archived.full && !archived.sessions.length)) &&
      !archived.loading &&
      !blocked
    )
      load();
  }, [load, open, archived, blocked]);
  useEffect(() => {
    if (!open || !archived.more || archived.full || archived.loading || blocked) return;
    const last = [...(list.current?.querySelectorAll("li[data-row-item]") ?? [])].at(-1);
    if (!last || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver((entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return;
      observer.disconnect();
      load();
    });
    observer.observe(last);
    return () => observer.disconnect();
  }, [load, open, archived, list, blocked, lastRow]);
}

/**
  All rows are one tab stop, and the arrow keys move between them in the order they are shown.
*/
export function SessionLists({ fallbackFocus }: { fallbackFocus: () => HTMLElement | null }) {
  const source = useSource();
  const state = useSourceState();
  const now = useMinuteClock();
  const history = useHistory();
  const { state: layout } = useLayout();
  const view = currentView(history);
  const openId = view.kind === "session" ? view.id : null;

  const arranged = useMemo(
    () =>
      arrange(
        state?.sessions.filter(
          (row) => !state.filter || row.machine === state.filter || row.state === "needs-you",
        ) ?? [],
        now,
      ),
    [state, now],
  );
  const archived = state?.archived ?? noArchived;
  const archivedCount = state?.archivedCount ?? null;
  const projects = useMemo(
    () => new Map((state?.projects ?? []).map((project) => [project.id, project.name])),
    [state],
  );
  const tree = families(state?.sessions);
  const sessions = tree.directory;
  const archivedRows = useMemo(() => {
    const seen = new Set<string>();
    return archived.sessions
      .map((held) => sessions.get(held.id) ?? held)
      .filter((session) => {
        if (seen.has(session.id) || sectionOf(session, now) !== "archived") return false;
        seen.add(session.id);
        return true;
      });
  }, [archived, sessions, now]);
  const drawers = (["snoozed", "archived"] as const).filter((drawer) =>
    drawer === "archived"
      ? archivedRows.length > 0 ||
        (state?.filter !== undefined && archivedCount === null) ||
        (archivedCount ?? 0) > 0
      : arranged.snoozed.length > 0,
  );
  const shownDrawer =
    layout.drawer !== null && drawers.includes(layout.drawer) ? layout.drawer : null;
  const [expanded, setExpanded] = useState(new Set<string>());
  const grouping = useSidebarGrouping();
  const listed = useMemo(
    () => [...arranged.sessions, ...arranged["needs-you"]].sort(orders.sessions),
    [arranged],
  );
  const lines = useMemo(() => {
    const build = (rows: readonly Session[]) => treeLines(rows, tree, expanded, openId);
    const main = build(listed);
    const groups = new Map<string, typeof main>();
    let current = "";
    for (const line of main) {
      if (line.depth === 0) {
        const row = line.row;
        current =
          grouping === "none" || !row ? "" : row.pinnedAt !== null ? "pinned" : row[grouping];
      }
      const group = groups.get(current) ?? [];
      group.push(line);
      groups.set(current, group);
    }
    const grouped = Array.from(groups, ([key, rows]) => {
      if (!key) return rows;
      const label =
        key === "pinned"
          ? "Pinned"
          : grouping === "project"
            ? projects.get(key)
            : state?.machines.find((m) => m.id === key)?.name;
      return [
        {
          key: "group:" + key,
          label: label ?? key,
          depth: 0,
          expanded: false,
          expandable: false,
          elsewhere: false,
        },
        ...rows,
      ];
    }).flat();
    return {
      sessions: grouped,
      snoozed: build(arranged.snoozed),
      archived: build(archivedRows),
    };
  }, [listed, grouping, projects, state, arranged, archivedRows, tree, expanded, openId]);
  const visible = [...lines.sessions, ...(shownDrawer ? lines[shownDrawer] : [])].flatMap((line) =>
    line.row ? [line.row.id] : [],
  );
  const references = new Map<string, SessionSource>();
  for (const row of [
    ...arranged.sessions,
    ...arranged["needs-you"],
    ...arranged.snoozed,
    ...archivedRows,
    ...(openId && sessions.has(openId) ? [sessions.get(openId)!] : []),
  ]) {
    const path = tree.paths.get(row.id);
    if (!path || !row.parent) continue;
    const target = source.forMachine?.(row.machine) ?? source;
    for (const parent of path.parents) references.set(parent.id, target);
    if (path.missing) references.set(path.missing, target);
  }
  const [activeRow, setActiveRow] = useState<string | null>(null);
  const tabbable =
    activeRow !== null && visible.includes(activeRow)
      ? activeRow
      : openId !== null && visible.includes(openId)
        ? openId
        : visible[0];

  const root = useRef<HTMLDivElement>(null);
  const latest = useRef({ visible, sessions, now, tabbable });
  latest.current = { visible, sessions, now, tabbable };

  const loadArchived = useCallback(() => source.loadArchived(), [source]);
  const archivedList = useRef<HTMLUListElement>(null);
  useArchivedPages(
    loadArchived,
    archived,
    shownDrawer === "archived",
    archivedList,
    lines.archived.at(-1)?.key,
  );

  const { notice, busy, run, dismiss } = useSessionActions().rows;
  const sectionNow = useCallback((id: string): Section | null => {
    const session = latest.current.sessions.get(id);
    return session ? sectionOf(session, latest.current.now) : null;
  }, []);

  const rowElement = useCallback(
    (id: string) =>
      [...(root.current?.querySelectorAll<HTMLElement>("button[data-row-id]") ?? [])].find(
        (element) => element.dataset.rowId === id,
      ) ?? null,
    [],
  );

  const focusTarget = useCallback(
    (id: string, index: number): HTMLElement | null => {
      const ids = latest.current.visible;
      if (ids.includes(id)) return rowElement(id);
      const neighbour = ids[Math.min(index, ids.length - 1)];
      return (neighbour !== undefined ? rowElement(neighbour) : null) ?? fallbackFocus();
    },
    [rowElement, fallbackFocus],
  );

  const focused = useRef<{ id: string; element: HTMLElement; index: number } | null>(null);
  const pendingFocus = useRef<string | null>(null);
  useLayoutEffect(() => {
    const pending = pendingFocus.current;
    pendingFocus.current = null;
    if (pending !== null) {
      rowElement(pending)?.focus();
      return;
    }
    const last = focused.current;
    if (!last || last.element.isConnected) return;
    const active = document.activeElement;
    if (active && active !== document.body) return;
    focused.current = null;
    focusTarget(last.id, last.index)?.focus();
  });

  const [menu, setMenu] = useState<MenuState | null>(null);
  const [archive, setArchive] = useState<{ targets: readonly MenuState[]; left: number } | null>(
    null,
  );
  const [rename, setRename] = useState<RenameState | null>(null);
  const renameRef = useRef(rename);
  renameRef.current = rename;

  const currentRoute = (target: MenuState) =>
    (source.forMachine?.(target.session.machine) ?? source) === target.source &&
    target.source.getConnection() === target.connection;
  const archiveTree = (target: MenuState) => {
    const live = families(actionState(target.source, target.connection)?.sessions);
    if (live.directory.get(target.id)?.archivedAt === null) return live;
  };
  const menuOpen =
    menu !== null && menu.open && currentRoute(menu) && sectionNow(menu.id) === menu.section;
  useEffect(() => {
    if (menu?.open && !menuOpen) setMenu({ ...menu, open: false });
  }, [menu, menuOpen]);
  const renameSection = rename && sectionNow(rename.id);
  useEffect(() => {
    if (rename && listOf(renameSection) !== listOf(rename.section)) setRename(null);
  }, [rename, renameSection]);

  const menuTarget = (session: Session, section: Section, anchor: Anchor): MenuState => {
    const target = source.forMachine?.(session.machine) ?? source;
    return {
      id: session.id,
      source: target,
      connection: target.getConnection(),
      section,
      session,
      anchor,
      index: latest.current.visible.indexOf(session.id),
      open: true,
      renaming: false,
    };
  };
  const openMenu = (session: Session, section: Section, anchor: Anchor) => {
    setRename(null);
    if (!selection.has(session.id)) clearSelection();
    setMenu(menuTarget(session, section, anchor));
  };
  const [undo, setUndo] = useState<{
    targets: readonly MenuState[];
    action: "archive" | "snooze";
    /** How many of the chosen sessions the action left alone. */
    left: number;
  }>();
  useEffect(() => {
    if (!undo) return;
    const timer = setTimeout(() => setUndo(undefined), 8000);
    return () => clearTimeout(timer);
  }, [undo]);
  function perform(target: MenuState, until?: number) {
    const action = until === undefined ? "archive" : "snooze";
    if (!currentRoute(target)) return;
    void run(target.session, action, async () => {
      const result = await (until === undefined
        ? target.source.archive(target.id)
        : target.source.snooze(target.id, until));
      if (result.ok) setUndo({ targets: [target], action, left: 0 });
      return result;
    });
  }
  async function undoLast({ targets, action }: NonNullable<typeof undo>) {
    setUndo(undefined);
    for (const target of targets) {
      if (!currentRoute(target)) continue;
      const { source: owner, session, id } = target;
      if (action === "archive") await run(session, "unarchive", () => owner.unarchive(id));
      else await run(session, "wake", () => owner.wake(id));
    }
  }

  const [selection, setSelection] = useState<ReadonlySet<string>>(noSelection);
  const [acting, setActing] = useState(false);
  const selectionAnchor = useRef<string | null>(null);
  const chosen = visible.flatMap((id) => (selection.has(id) ? [sessions.get(id)!] : []));
  const offered: Record<SelectionAction, Session[]> = {
    pin: applicable("pin", chosen, tree, now),
    unpin: applicable("unpin", chosen, tree, now),
    "mark as read": applicable("mark as read", chosen, tree, now),
    snooze: applicable("snooze", chosen, tree, now),
    archive: applicable("archive", chosen, tree, now),
  };
  const clearSelection = () => {
    selectionAnchor.current = null;
    setSelection(noSelection);
  };
  const toggleSelected = (id: string) => {
    selectionAnchor.current = id;
    setSelection((previous) => {
      const shown = new Set(latest.current.visible);
      const next = new Set([...previous].filter((row) => shown.has(row)));
      if (!next.delete(id)) next.add(id);
      return next;
    });
  };
  const selectTo = (from: string, to: string) => {
    selectionAnchor.current ??= from;
    setSelection(new Set(rowsBetween(visible, selectionAnchor.current, to)));
  };
  const leaveSelection = () => {
    const first = chosen[0];
    const element = document.activeElement;
    if (first && element instanceof HTMLElement && element.closest("[role=toolbar], [role=menu]"))
      focused.current = { id: first.id, element, index: visible.indexOf(first.id) };
    clearSelection();
  };
  async function actOnAll(
    action: SelectionAction,
    targets: readonly MenuState[],
    left: number,
    until: number,
  ) {
    setActing(true);
    leaveSelection();
    const done: MenuState[] = [];
    for (const target of targets) {
      if (!currentRoute(target)) continue;
      const { source: owner, session, id } = target;
      await run(session, action, async () => {
        const result = await {
          pin: () => owner.pin(id),
          unpin: () => owner.unpin(id),
          "mark as read": () => owner.markRead(id),
          snooze: () => owner.snooze(id, until),
          archive: () => owner.archive(id),
        }[action]();
        if (result.ok) done.push(target);
        return result;
      });
    }
    setActing(false);
    if (done.length && (action === "archive" || action === "snooze"))
      setUndo({ targets: done, action, left });
  }
  const actOnSelection = (action: SelectionAction, until = 0) => {
    const targets = offered[action].map((session) =>
      menuTarget(session, sectionOf(session, now), pointAnchor(0, 0)),
    );
    if (action === "pin") targets.reverse();
    if (action !== "archive") {
      void actOnAll(action, targets, chosen.length - targets.length, until);
      return;
    }
    const along = new Set(targets.flatMap(({ id }) => tree.descendants.get(id) ?? []));
    const left = chosen.filter(
      (session) => !along.has(session) && !targets.some((target) => target.id === session.id),
    ).length;
    if (asksFirst("archive") && targets.some(takesOthersAlong)) setArchive({ targets, left });
    else void actOnAll(action, targets, left, until);
  };
  const takesOthersAlong = (target: MenuState) => {
    const live = archiveTree(target);
    return (
      !!live && (live.descendants.has(target.id) || live.unresolved.has(target.session.machine))
    );
  };
  const archiveSession = (target: MenuState) => {
    if (!currentRoute(target) || !archiveTree(target)) return;
    if (asksFirst("archive") && takesOthersAlong(target))
      setArchive({ targets: [target], left: 0 });
    else perform(target);
  };

  const startRename = (id: string, section: Section) => {
    if (!busy.has(id)) setRename({ id, section });
  };

  const saveRename = (id: string, section: Section, text: string) => {
    const current = renameRef.current;
    if (!current || current.id !== id || listOf(sectionNow(id)) !== listOf(section)) return;
    setRename(null);
    pendingFocus.current = id;
    const session = latest.current.sessions.get(id);
    const title = text.trim();
    if (session && title && title !== session.title) {
      void run(session, "rename", () => source.rename(id, title));
    }
  };

  const cancelRename = (id: string) => {
    if (renameRef.current?.id !== id) return;
    setRename(null);
    pendingFocus.current = id;
  };

  const navigate = (id: string, key: string) => {
    const ids = latest.current.visible;
    const index = ids.indexOf(id);
    const next =
      key === "Home"
        ? 0
        : key === "End"
          ? ids.length - 1
          : key === "ArrowUp"
            ? Math.max(0, index - 1)
            : Math.min(ids.length - 1, index + 1);
    const target = ids[next];
    if (target !== undefined) rowElement(target)?.focus();
  };

  const [branches, setBranches] = useState(new Map<string, string | undefined>());
  const report = useCallback(
    (project: string, branch: string | undefined) =>
      setBranches((old) => (old.get(project) === branch ? old : new Map(old).set(project, branch))),
    [],
  );
  const projectRuns = new Map<string, boolean>();
  const rows = (list: keyof typeof lines) =>
    lines[list].map((line) => {
      const { row: session, label, depth, key, expandable, expanded: open, elsewhere } = line;
      const style = { paddingInlineStart: depth * levelIndent };
      if (!session)
        return (
          <li key={key} style={style} className="truncate text-small text-muted">
            <bdi>{label}</bdi>
          </li>
        );
      const section = sectionOf(session, now);
      const running = runningBelow(tree, session.id);
      const toggle = (next: boolean) => {
        if (next === open) return;
        if (
          !next &&
          focused.current &&
          tree.paths.get(focused.current.id)?.parents.some((p) => p.id === session.id)
        ) {
          rowElement(session.id)
            ?.closest("li")
            ?.querySelector<HTMLButtonElement>("button[aria-expanded]")
            ?.focus();
        }
        setExpanded((before) => {
          const after = new Set(before);
          if (next) after.add(session.id);
          else after.delete(session.id);
          return after;
        });
      };
      const project = projects.get(session.project) ?? "Unknown project";
      const machine = state?.machines.find((m) => m.id === session.machine);
      const target = source.forMachine?.(session.machine) ?? source;
      const online = ready(machine?.connection ?? target.getConnection());
      const worktree = folderOwner(session, state?.sessions).worktree;
      if (!worktree && online && projects.has(session.project))
        projectRuns.set(
          session.project,
          !!projectRuns.get(session.project) || session.state === "working",
        );
      const actions = online && section === "sessions" && rename?.id !== session.id;
      const actionTarget = () =>
        menuTarget(session, section, rowElement(session.id) ?? pointAnchor(0, 0));
      const common = {
        branch: worktree?.branch ?? branches.get(session.project),
        machine,
        session,
        project,
        section,
        now,
        current: session.id === openId,
        subagents: expandable
          ? {
              open,
              elsewhere,
              count: running.length,
              waiting: running.some((child) => child.state === "needs-you"),
            }
          : undefined,
      };
      return (
        <li
          key={key}
          style={style}
          className="relative flex min-w-0 items-center"
          data-row-item=""
          onFocus={(event) => {
            focused.current = {
              id: session.id,
              element: event.target,
              index: latest.current.visible.indexOf(session.id),
            };
            setActiveRow(session.id);
          }}
          onBlur={(event) => {
            const next = event.relatedTarget;
            const toRow =
              next instanceof Element &&
              next.closest("li[data-row-item]") !== null &&
              root.current?.contains(next) === true;
            if (!toRow) setActiveRow(null);
            const element = event.target;
            queueMicrotask(() => {
              if (element.isConnected && focused.current?.element === element) {
                focused.current = null;
              }
            });
          }}
        >
          {expandable && (
            <button
              type="button"
              aria-label={`${open ? "Hide" : "Show"} subagents of ${label}`}
              aria-expanded={open}
              onClick={() => toggle(!open)}
              style={{ insetInlineStart: depth * levelIndent - listInset }}
              className="absolute inset-y-0 z-1 grid w-4.5 place-items-center rounded-md text-muted transition-colors outline-offset-[-2px] hover:bg-hover hover:text-primary"
            >
              <ChevronRight aria-hidden className={cx("size-3.5", open && "rotate-90")} />
            </button>
          )}
          <SessionActions
            enabled={actions && !chosen.length}
            active={common.current}
            busy={busy.has(session.id)}
            canArchive={session.state !== "working" && !session.hold && !running.length}
            snooze={(until) => perform(actionTarget(), until)}
            archive={() => archiveSession(actionTarget())}
          >
            {rename?.id === session.id && listOf(rename.section) === listOf(section) ? (
              <RenamingRow
                {...common}
                onSave={(text) => saveRename(session.id, section, text)}
                onCancel={() => cancelRename(session.id)}
              />
            ) : (
              <SessionRow
                {...common}
                selected={selection.has(session.id)}
                tabbable={session.id === tabbable}
                onOpen={() => {
                  clearSelection();
                  openSession(source, session);
                }}
                onSelect={(how) =>
                  how === "toggle"
                    ? toggleSelected(session.id)
                    : selectTo(openId ?? session.id, session.id)
                }
                onContextMenu={({ x, y }) => openMenu(session, section, pointAnchor(x, y))}
                keys={{
                  ...(expandable && { onExpand: toggle }),
                  onNavigate: (key) => navigate(session.id, key),
                  onRename: () => startRename(session.id, section),
                  onMenuKey: (row) => openMenu(session, section, row),
                  onToggleSelected: () => toggleSelected(session.id),
                  onExtendSelection: (key) => {
                    const next =
                      visible[visible.indexOf(session.id) + (key === "ArrowUp" ? -1 : 1)];
                    if (next === undefined) return;
                    selectTo(session.id, next);
                    rowElement(next)?.focus();
                  },
                  onSelectAll: () =>
                    setSelection(
                      new Set(lines[list].flatMap((line) => (line.row ? [line.row.id] : []))),
                    ),
                  onClearSelection: () => {
                    if (!chosen.length) return false;
                    clearSelection();
                    return true;
                  },
                }}
              />
            )}
          </SessionActions>
        </li>
      );
    });

  const dismissNotice = () => {
    dismiss();
    const { tabbable: row } = latest.current;
    ((row !== undefined ? rowElement(row) : null) ?? fallbackFocus())?.focus();
  };
  const confirming = archive?.targets.flatMap((target) => {
    const live = archiveTree(target);
    const session = live?.directory.get(target.id);
    return live && session ? [{ target, live, session }] : [];
  });
  const menuSession = menu ? (sessions.get(menu.id) ?? menu.session) : null;

  return (
    <div ref={root} className="flex min-h-0 flex-1 flex-col [container-type:size]">
      {[...references].map(([id, target]) => (
        <ParentReference key={id} id={id} source={target} />
      ))}
      <FilterNotice onEnd={() => fallbackFocus()?.focus()} />
      <ScrollArea className="min-h-0 flex-1">
        {/* The scroll content is as wide as its widest child. Containment keeps a long title
            from widening it, so the title is cut instead. */}
        <div className="[contain:inline-size]">
          {listed.length > 0 ? (
            <ul aria-label="Sessions" className="flex flex-col gap-0.5 px-2 pb-2">
              {rows("sessions")}
            </ul>
          ) : null}
        </div>
      </ScrollArea>
      {chosen.length > 0 && (
        <SelectionBar
          count={chosen.length}
          applicable={offered}
          busy={acting}
          act={actOnSelection}
          onClear={leaveSelection}
        />
      )}
      {undo?.targets.some(currentRoute) && (
        <div
          role="status"
          className="mx-2 flex items-center justify-between rounded-md bg-elevated px-2 py-1 text-small"
        >
          <span className="min-w-0">{undoText(undo.action, undo.targets.length, undo.left)}</span>
          <Button onClick={() => void undoLast(undo)}>Undo</Button>
        </div>
      )}
      <ActionNotice notice={notice} onTimeout={dismiss} onDismiss={dismissNotice} />
      {drawers.length > 0 ? (
        <div className="flex shrink-0 flex-col px-2 py-1.5">
          {drawers.map((drawer) =>
            drawer === "archived" ? (
              <DrawerPart
                key={drawer}
                drawer={drawer}
                count={archivedCount}
                open={shownDrawer === drawer}
                onOpen={() => {
                  if (!archived.loaded) loadArchived();
                }}
                listRef={archivedList}
              >
                {rows(drawer)}
                {!!archived.incomplete?.length && (
                  <li className="px-2 text-muted">
                    Partial results. Incomplete on {archived.incomplete.join(", ")}.
                  </li>
                )}
                <ArchivedEnd archived={archived} onRetry={() => source.loadArchived(true)} />
              </DrawerPart>
            ) : (
              <DrawerPart
                key={drawer}
                drawer={drawer}
                count={arranged.snoozed.length}
                open={shownDrawer === drawer}
              >
                {rows(drawer)}
              </DrawerPart>
            ),
          )}
        </div>
      ) : null}
      {Array.from(projectRuns, ([project, running]) => (
        <ProjectBranch key={project} project={project} running={running} report={report} />
      ))}
      {archive && confirming && confirming.length > 0 && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) setArchive(null);
          }}
          {...archiveQuestion(confirming)}
          footer={
            <>
              <Button onClick={() => setArchive(null)}>Cancel</Button>
              <Button
                variant="primary"
                onClick={() => {
                  setArchive(null);
                  const targets = confirming.map(({ target }) => target);
                  if (archive.targets.length > 1 || selection.has(targets[0]!.id))
                    void actOnAll("archive", targets, archive.left, 0);
                  else perform(targets[0]!);
                }}
              >
                Archive
              </Button>
            </>
          }
        />
      )}
      {menu && menuSession ? (
        <AnchoredMenu
          open={menuOpen}
          anchor={menu.anchor}
          onClose={() => setMenu((current) => (current ? { ...current, open: false } : null))}
          finalFocus={() => (menu.renaming ? false : (focusTarget(menu.id, menu.index) ?? true))}
        >
          {chosen.length > 1 && selection.has(menu.id) ? (
            <SelectionMenuItems applicable={offered} busy={acting} act={actOnSelection} />
          ) : (
            <RowMenuItems
              session={menuSession}
              section={menu.section}
              source={menu.source}
              busy={busy.has(menuSession.id)}
              invoker={() => focusTarget(menu.id, menu.index)}
              snooze={(until) => perform(menu, until)}
              run={(action, call) => {
                if (!currentRoute(menu)) return;
                if (action === "archive") return archiveSession(menu);
                void run(menuSession, action, call);
              }}
              onRename={() => {
                setMenu({ ...menu, open: false, renaming: true });
                startRename(menu.id, menu.section);
              }}
            />
          )}
        </AnchoredMenu>
      ) : null}
    </div>
  );
}
