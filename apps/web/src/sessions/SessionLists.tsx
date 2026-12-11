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
import { cx } from "../ui/classes";
import { AnchoredMenu } from "../ui/Menu";
import { ScrollArea } from "../ui/ScrollArea";
import { useSource, useSourceState } from "./data";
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
  children,
}: {
  drawer: Drawer;
  count: number;
  open: boolean;
  children: ReactNode;
}) {
  const label = drawerLabels[drawer];
  return (
    <Collapsible.Root open={open} onOpenChange={() => toggleDrawer(drawer)}>
      <Collapsible.Trigger
        className={cx(
          "flex h-8 w-full items-center gap-2 rounded-md px-2.5 text-ui text-muted",
          "transition-colors select-none hover:bg-hover hover:text-primary",
        )}
      >
        <span className="min-w-0 flex-1 truncate text-left">{label}</span>
        <span className="text-meta text-subtle">{count}</span>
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
          <ul aria-label={label} className="flex flex-col gap-0.5 py-0.5 [contain:inline-size]">
            {children}
          </ul>
        </ScrollArea>
      </Collapsible.Panel>
    </Collapsible.Root>
  );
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

  const arranged = useMemo(() => arrange(state?.sessions ?? [], now), [state, now]);
  const projects = useMemo(
    () => new Map((state?.projects ?? []).map((project) => [project.id, project.name])),
    [state],
  );
  const sessions = useMemo(
    () => new Map((state?.sessions ?? []).map((session) => [session.id, session])),
    [state],
  );
  const shownDrawer =
    layout.drawer !== null && arranged[layout.drawer].length > 0 ? layout.drawer : null;
  const visible = useMemo(
    () =>
      [
        ...arranged["needs-you"],
        ...arranged.sessions,
        ...(shownDrawer ? arranged[shownDrawer] : []),
      ].map((session) => session.id),
    [arranged, shownDrawer],
  );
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
  const latest = useRef({ visible, sessions, now });
  latest.current = { visible, sessions, now };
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
  const menuOpen = menu !== null && menu.open && sectionNow(menu.id) === menu.section;
  useEffect(() => {
    if (menu?.open && !menuOpen) setMenu({ ...menu, open: false });
  }, [menu, menuOpen]);
  useEffect(() => {
    if (rename && sectionNow(rename.id) !== rename.section) setRename(null);
  });

  const openMenu = (session: Session, section: Section, anchor: Anchor) => {
    setRename(null);
    setMenu({
      id: session.id,
      section,
      session,
      anchor,
      index: latest.current.visible.indexOf(session.id),
      open: true,
      renaming: false,
    });
  };

  const startRename = (id: string, section: Section) => setRename({ id, section });

  const saveRename = (id: string, section: Section, text: string) => {
    const current = renameRef.current;
    if (!current || current.id !== id || sectionNow(id) !== section) return;
    setRename(null);
    pendingFocus.current = id;
    const session = latest.current.sessions.get(id);
    const title = text.trim();
    if (session && title && title !== session.title) void source.rename(id, title);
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

  const rows = (section: Section, list: readonly Session[]) =>
    list.map((session) => {
      const project = projects.get(session.project) ?? "Unknown project";
      const common = { session, project, section, now, current: session.id === openId };
      return (
        <li
          key={session.id}
          className="min-w-0"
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
          {rename?.id === session.id && rename.section === section ? (
            <RenamingRow
              {...common}
              onSave={(text) => saveRename(session.id, section, text)}
              onCancel={() => cancelRename(session.id)}
            />
          ) : (
            <SessionRow
              {...common}
              tabbable={session.id === tabbable}
              onOpen={() => openSession(source, session)}
              onContextMenu={({ x, y }) => openMenu(session, section, pointAnchor(x, y))}
              keys={{
                onNavigate: (key) => navigate(session.id, key),
                onRename: () => startRename(session.id, section),
                onMenuKey: (row) => openMenu(session, section, row),
              }}
            />
          )}
        </li>
      );
    });

  const needsYou = arranged["needs-you"];
  const listed = arranged.sessions;
  const empty = state !== undefined && state.sessions.length === 0;
  const drawers = (["snoozed", "archived"] as const).filter(
    (drawer) => arranged[drawer].length > 0,
  );
  const menuSession = menu ? (sessions.get(menu.id) ?? menu.session) : null;

  return (
    <div ref={root} className="flex min-h-0 flex-1 flex-col [container-type:size]">
      <ScrollArea className="min-h-0 flex-1">
        {/* The scroll content is as wide as its widest child. Containment keeps a long title
            from widening it, so the title is cut instead. */}
        <div className="[contain:inline-size]">
          {state === undefined ? <ConnectionNotice /> : null}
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
                {rows("needs-you", needsYou)}
              </ul>
            </section>
          ) : null}
          {listed.length > 0 ? (
            <>
              <h2 className="px-4 pt-1 pb-1 text-micro text-subtle uppercase">Sessions</h2>
              <ul aria-label="Sessions" className="flex flex-col gap-0.5 px-2 pb-2">
                {rows("sessions", listed)}
              </ul>
            </>
          ) : null}
        </div>
      </ScrollArea>
      {drawers.length > 0 ? (
        <div className="flex shrink-0 flex-col border-t border-line px-2 py-1.5">
          {drawers.map((drawer) => (
            <DrawerPart
              key={drawer}
              drawer={drawer}
              count={arranged[drawer].length}
              open={shownDrawer === drawer}
            >
              {rows(drawer, arranged[drawer])}
            </DrawerPart>
          ))}
        </div>
      ) : null}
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
            source={source}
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
