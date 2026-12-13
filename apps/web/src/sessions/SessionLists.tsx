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
import { ConnectionNotice } from "../connection/ConnectionNotice";
import { currentView, useHistory } from "../history/history";
import { toggleDrawer, useLayout, type Drawer } from "../layout/layout";
import { Badge } from "../ui/Badge";
import { Button } from "../ui/Button";
import { cx } from "../ui/classes";
import { cut } from "../ui/cut";
import { AnchoredMenu } from "../ui/Menu";
import { ScrollArea } from "../ui/ScrollArea";
import { useSessionActions } from "../worktrees/SessionWorktree";
import { families, runningBelow, treeLines, sessionTitle } from "./subagents";
import { Dialog } from "../ui/Dialog";
import { ActionNotice } from "./ActionNotice";
import {
  actionState,
  SourceProvider,
  noArchived,
  useSource,
  useSourceState,
  type ArchivedList,
  type SessionSource,
} from "./data";
import { arrange, sectionOf, type Section, type Session } from "./model";
import { openSession } from "./open";
import { RowMenuItems } from "./RowMenu";
import { RenamingRow, SessionRow } from "./SessionRow";

const minute = 60_000;

/** The time, updated every minute. Relative times and snoozes that end follow it. */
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
  /** The session when the menu opened, so the menu keeps its items while it closes. */
  session: Session;
  anchor: Anchor;
  /** The row's place among the visible rows when the menu opened. */
  index: number;
  open: boolean;
  /** Set when Rename was chosen: the field takes focus, not the row. */
  renaming: boolean;
}

interface RenameState {
  id: string;
  section: Section;
}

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
  /** Null shows no number. */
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
        <ScrollArea className="max-h-[50cqh]">
          <ul
            ref={listRef}
            aria-label={label}
            className="flex flex-col gap-0.5 py-0.5 [contain:inline-size]"
          >
            {children}
          </ul>
        </ScrollArea>
      </Collapsible.Panel>
    </Collapsible.Root>
  );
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
  The sidebar's lists: Needs you and Sessions in the list area, which scrolls, and the
  Snoozed and Archived drawers below it. All rows are one tab stop, and the arrow keys move
  between them in the order they are shown.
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
  const lines = useMemo(() => {
    const build = (rows: readonly Session[]) => treeLines(rows, tree, expanded, openId);
    return {
      "needs-you": build(arranged["needs-you"]),
      sessions: build(arranged.sessions),
      snoozed: build(arranged.snoozed),
      archived: build(archivedRows),
    };
  }, [arranged, archivedRows, tree, expanded, openId]);
  const visible = [
    ...lines["needs-you"],
    ...lines.sessions,
    ...(shownDrawer ? lines[shownDrawer] : []),
  ].flatMap((line) => (line.row ? [line.row.id] : []));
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
  // While focus is on a row, that row is the tab stop. Otherwise it is the open session's
  // row when it is visible, or else the first row.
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

  /** The row to focus for a row that may have moved or left: itself, its place, or Search. */
  const focusTarget = useCallback(
    (id: string, index: number): HTMLElement | null => {
      const ids = latest.current.visible;
      if (ids.includes(id)) return rowElement(id);
      const neighbour = ids[Math.min(index, ids.length - 1)];
      return (neighbour !== undefined ? rowElement(neighbour) : null) ?? fallbackFocus();
    },
    [rowElement, fallbackFocus],
  );

  // Focus follows a row that moves, and goes to its place when it leaves the visible rows.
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
  const [rename, setRename] = useState<RenameState | null>(null);
  const renameRef = useRef(rename);
  renameRef.current = rename;

  // A row's menu closes, and its rename is cancelled, when the row moves or is removed.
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
  useEffect(() => {
    if (rename && sectionNow(rename.id) !== rename.section) setRename(null);
  });

  const openMenu = (session: Session, section: Section, anchor: Anchor) => {
    setRename(null);
    const target = source.forMachine?.(session.machine) ?? source;
    setMenu({
      id: session.id,
      source: target,
      connection: target.getConnection(),
      section,
      session,
      anchor,
      index: latest.current.visible.indexOf(session.id),
      open: true,
      renaming: false,
    });
  };

  const startRename = (id: string, section: Section) => {
    if (!busy.has(id)) setRename({ id, section });
  };

  const saveRename = (id: string, section: Section, text: string) => {
    const current = renameRef.current;
    if (!current || current.id !== id || sectionNow(id) !== section) return;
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

  const rows = (section: Section) =>
    lines[section].map((line) => {
      const { row: session, label, depth, key, expandable, expanded: open, elsewhere } = line;
      const style = { paddingInlineStart: depth * 10 };
      if (!session)
        return (
          <li key={key} style={style} className="truncate text-small text-muted">
            <bdi>{label}</bdi>
          </li>
        );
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
      const common = {
        machine: state?.machines.find((m) => m.id === session.machine),
        session,
        project,
        section,
        now,
        current: session.id === openId,
      };
      return (
        <li
          key={key}
          style={style}
          className="flex min-w-0 items-center"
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
            // Focus that left a row still on the page went elsewhere on purpose: the row no
            // longer has focus to hand on. A row that was removed keeps its record, so focus
            // can follow it.
            const element = event.target;
            queueMicrotask(() => {
              if (element.isConnected && focused.current?.element === element) {
                focused.current = null;
              }
            });
          }}
        >
          {expandable && (
            <Button
              aria-label={`${open ? "Hide" : "Show"} subagents of ${label}`}
              aria-expanded={open}
              onClick={() => toggle(!open)}
              className="shrink-0 px-0.5!"
            >
              <ChevronRight aria-hidden className={cx("size-3.5", open && "rotate-90")} />
            </Button>
          )}
          <div className="min-w-0 flex-1">
            {rename?.id === session.id && rename.section === section ? (
              <RenamingRow
                {...common}
                onSave={(text) => saveRename(session.id, section, text)}
                onCancel={() => cancelRename(session.id)}
              />
            ) : (
              <SessionRow
                {...common}
                subagents={
                  expandable
                    ? {
                        open,
                        elsewhere,
                        count: running.length,
                        waiting: running.some((child) => child.state === "needs-you"),
                      }
                    : undefined
                }
                tabbable={session.id === tabbable}
                onOpen={() => openSession(source, session)}
                onContextMenu={({ x, y }) => openMenu(session, section, pointAnchor(x, y))}
                keys={{
                  ...(expandable && { onExpand: toggle }),
                  onNavigate: (key) => navigate(session.id, key),
                  onRename: () => startRename(session.id, section),
                  onMenuKey: (row) => openMenu(session, section, row),
                }}
              />
            )}
          </div>
        </li>
      );
    });

  const needsYou = arranged["needs-you"];
  const listed = arranged.sessions;
  const empty =
    state !== undefined &&
    !needsYou.length &&
    !listed.length &&
    !arranged.snoozed.length &&
    !archivedCount;
  const dismissNotice = () => {
    dismiss();
    const { tabbable: row } = latest.current;
    ((row !== undefined ? rowElement(row) : null) ?? fallbackFocus())?.focus();
  };
  const [archive, setArchive] = useState<MenuState | null>(null);
  const confirming = archive && archiveTree(archive);
  const chosen = archive && confirming?.directory.get(archive.id);
  const count =
    chosen && confirming
      ? (confirming.descendants.get(chosen.id)?.filter((row) => row.archivedAt === null).length ??
        0)
      : 0;
  const menuSession = menu ? (sessions.get(menu.id) ?? menu.session) : null;

  return (
    <div ref={root} className="flex min-h-0 flex-1 flex-col [container-type:size]">
      {[...references].map(([id, target]) => (
        <ParentReference key={id} id={id} source={target} />
      ))}
      <ScrollArea className="min-h-0 flex-1">
        {/* The scroll content is as wide as its widest child. Containment keeps a long title
            from widening it, so the title is cut instead. */}
        <div className="[contain:inline-size]">
          {source.forMachine ? (
            state?.machines
              .filter((m) => m.active || state.filter === m.id)
              .map((m) => (
                <SourceProvider key={m.id} source={source.forMachine!(m.id)}>
                  <ConnectionNotice
                    hasData={m.connection.source === "sample" || m.connection.live}
                  />
                </SourceProvider>
              ))
          ) : (
            <ConnectionNotice hasData={state !== undefined} />
          )}
          {empty ? <p className="px-4 py-2 text-muted">No sessions yet</p> : null}
          {needsYou.length > 0 ? (
            <section
              data-block="needs-you"
              className="mx-2 mb-2 rounded-lg border border-line bg-surface-2 p-1"
            >
              <div className="flex items-center justify-between gap-2 px-1.5 pt-0.5 pb-1">
                <h2 className="text-micro uppercase">Needs you</h2>
                <Badge variant="approval">{needsYou.length}</Badge>
              </div>
              <ul aria-label="Needs you" className="flex flex-col gap-1">
                {rows("needs-you")}
              </ul>
            </section>
          ) : null}
          {listed.length > 0 ? (
            <>
              <h2 className="px-4 pt-1 pb-1 text-micro text-subtle uppercase">Sessions</h2>
              <ul aria-label="Sessions" className="flex flex-col gap-0.5 px-2 pb-2">
                {rows("sessions")}
              </ul>
            </>
          ) : null}
        </div>
      </ScrollArea>
      <ActionNotice notice={notice} onTimeout={dismiss} onDismiss={dismissNotice} />
      {drawers.length > 0 ? (
        <div className="flex shrink-0 flex-col border-t border-line px-2 py-1.5">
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
      {archive && chosen && confirming && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) setArchive(null);
          }}
          title="Archive this session and its subagents?"
          description={`Archiving ${sessionTitle(chosen)} also archives all its unarchived subagents. Known unarchived subagents: ${count}.${confirming.unresolved.has(chosen.machine) ? " Some parent sessions could not be found." : ""}`}
          footer={
            <>
              <Button onClick={() => setArchive(null)}>Cancel</Button>
              <Button
                variant="primary"
                onClick={() => {
                  setArchive(null);
                  if (!archiveTree(archive)) return;
                  void run(chosen, "archive", () => archive.source.archive(chosen.id));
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
          <RowMenuItems
            session={menuSession}
            section={menu.section}
            source={menu.source}
            busy={busy.has(menuSession.id)}
            invoker={() => focusTarget(menu.id, menu.index)}
            run={(action, call) => {
              if (!currentRoute(menu)) return;
              if (action === "archive") {
                const live = archiveTree(menu);
                if (!live) return;
                if (live.descendants.has(menu.id) || live.unresolved.has(menuSession.machine)) {
                  setArchive(menu);
                  return;
                }
              }
              void run(menuSession, action, call);
            }}
            onRename={() => {
              setMenu({ ...menu, open: false, renaming: true });
              startRename(menu.id, menu.section);
            }}
          />
        </AnchoredMenu>
      ) : null}
    </div>
  );
}
