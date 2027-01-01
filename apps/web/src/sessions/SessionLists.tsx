import { useDesktop } from "../connection";
import { canDropFiles, dropFiles } from "../composer";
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
import {
  drawers as allDrawers,
  showSidebar,
  toggleDrawer,
  useLayout,
  type Drawer,
} from "../layout/layout";
import { privateFilesFeature, type Result } from "@whaleshark/protocol";
import { Checkbox } from "../ui/Checkbox";
import { fileSize } from "../files";
import { ok, type Outcome } from "./project-actions";
import { hasFeature, ready } from "./ready";
import { Button } from "../ui/Button";
import { cx } from "../ui/classes";
import { cut } from "../ui/cut";
import { limited, matching, ShownOnly, useShowOnly } from "../sidebar-filter";
import { ConnectionIcon } from "../machines";
import { NextRequest } from "../requests/NextRequest";
import { useHoverCard } from "../ui/hover-card";
import { AnchoredMenu } from "../ui/Menu";
import { ScrollArea } from "../ui/ScrollArea";
import { useSessionActions } from "../worktrees/SessionWorktree";
import {
  families,
  type Families,
  listFamilies,
  runningBelow,
  sessionTitle,
  treeLines,
} from "./subagents";
import { Dialog } from "../ui/Dialog";
import { PathText } from "../git";
import { DeletedWorktree } from "./DeletedWorktree";
import { ActionNotice } from "./ActionNotice";
import {
  noArchived,
  useSource,
  useSourceState,
  type ArchivedList,
  type SessionSource,
} from "./data";
import {
  arrangeList,
  withoutFolderGroup,
  foldTime,
  needsYouGroup,
  newGroup,
  recentGroup,
  waitingBelow,
  workingGroup,
  type ListEntry,
} from "./arrangement";
import { useMinuteClock } from "./minute-clock";
import { rowTime } from "./StateMark";
import { SessionCard } from "./SessionCard";
import { useSessionFacts } from "./session-facts";
import { ownerOf, ownSessions } from "./owner";
import { arrange, folderOwner, moving, sectionOf, type Section, type Session } from "./model";
import { useFolderArrangement } from "../folder-pins";
import { pinSetting, sessionPins } from "./session-pins";
import { usePinMoves } from "./PinMoves";
import { useFolderMoves } from "./FolderMoves";
import { joinProjects } from "./joined";
import { openSession } from "./open";
import { useSessionDrag } from "./session-drag";
import { folderPickerOpen } from "./SessionFeedback";
import { useActionDrag } from "./action-drag";
import {
  applyToList,
  availableOn,
  currentRoute as sameRoute,
  liveFamily,
  loadedRows,
  planArchive,
  sameRow,
  successful,
  targetOf,
  undoList,
  type ListChange,
  type ListTarget,
  type UndoableAction,
} from "./list-actions";
import { useMakeFolder } from "./MakeFolder";
import { RowMenuItems } from "./RowMenu";
import { GroupHeading, ProjectGroupHeading } from "./ProjectGroupHeading";
import {
  applicable,
  countSessions,
  coveredBy,
  rowsBetween,
  type SelectionAction,
} from "./selection";
import { SelectionBar, SelectionMenuItems } from "./SelectionActions";
import { SnoozeDialog } from "./SnoozeDialog";
import { chooseTime, type SnoozeUntil } from "./snooze-times";
import { forwarding } from "./forwarding";
import { indentOf, ListedRow, type RowHandlers, type RowList } from "./ListedRow";
import { asksFirst } from "../settings/confirmations";
import { type GiveTitle, provideGiveTitle } from "./header-rename";
import { provideListedRows } from "./listed-rows";
import { provideOpenSessionActions, showingFailure } from "./open-actions";
import { useSavedSetting } from "../saved-settings";
import { directorySummary } from "../connection";

type Anchor = Element | { getBoundingClientRect: () => DOMRect };

interface MenuState extends ListTarget {
  section: Section;
  anchor: Anchor;
  index: number;
  open: boolean;
  renaming: boolean;
}

function DeleteSession({
  target,
  cancel,
  confirm,
}: {
  target: MenuState;
  cancel: () => void;
  confirm: (deleteFiles: boolean, removeWorktree?: string) => void;
}) {
  const [preview, setPreview] = useState<Outcome<Result<"sessions.privateFiles">>>();
  const [remove, setRemove] = useState(false);
  const [removeWorktree, setRemoveWorktree] = useState<string>();
  const check = hasFeature(target.connection, privateFilesFeature);
  useEffect(() => {
    if (!check) return;
    let current = true;
    void target.source.privateFiles(target.id).then((result) => {
      if (current) setPreview(result);
    });
    return () => {
      current = false;
    };
  }, [target, check]);
  const folder = preview?.ok && preview.value.folder;
  const worktree = preview?.ok && preview.value.worktree;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) cancel();
      }}
      title={
        <span className="block text-balance wrap-anywhere whitespace-normal">
          Delete “{sessionTitle(target.session)}”?
        </span>
      }
      description={
        check && !preview
          ? "Checking the session’s files…"
          : preview && !preview.ok
            ? preview.failure.message
            : folder
              ? "This cannot be undone. " +
                (folder.shared
                  ? "Another session uses this folder. Its files stay."
                  : folder.bytes === undefined
                    ? "Files in the folder stay."
                    : "Files stay here unless you delete them too.")
              : worktree
                ? "This cannot be undone."
                : "This cannot be undone. Files in the folder stay."
      }
      footer={
        <>
          <Button onClick={cancel}>Cancel</Button>
          <Button
            variant="danger"
            disabled={check && !preview?.ok}
            onClick={() => confirm(remove, removeWorktree)}
          >
            Delete
          </Button>
        </>
      }
    >
      {folder && (
        <>
          <p>
            Private folder (
            {folder.bytes === undefined ? "size unavailable" : fileSize(folder.bytes)})
          </p>
          <p className="font-code wrap-anywhere select-text">{folder.path}</p>
          {!folder.shared && folder.bytes !== undefined && (
            <Checkbox label="Also delete the files" checked={remove} onCheckedChange={setRemove} />
          )}
        </>
      )}
      {worktree && (
        <DeletedWorktree worktree={worktree} remove={removeWorktree} onRemove={setRemoveWorktree} />
      )}
    </Dialog>
  );
}

/** What is still on the disk after a session was deleted. */
interface Kept {
  path: string;
  title: string;
  description: string;
  message?: string;
}

function keptAfter(
  { keptPath, keptWorktree }: Result<"sessions.delete">,
  deleteFiles: boolean,
): Kept | undefined {
  if (keptWorktree)
    return {
      path: keptWorktree.folder,
      title: "Could not remove the worktree",
      description: "The session was deleted, but its worktree is still here.",
      message: keptWorktree.message,
    };
  if (keptPath)
    return {
      path: keptPath,
      title: deleteFiles ? "Could not delete all the files" : "Files kept",
      description: "The session was deleted. You can find the remaining files here.",
    };
}

interface ListRequest {
  targets: readonly ListTarget[];
  selected: ReadonlySet<string>;
  single?: boolean;
}

interface Snoozing extends ListRequest {
  /** Where the first of them stood in the lists. */
  index: number;
  /** What gets the focus back. The row of the first session when null. */
  invoker: HTMLElement | null;
}

interface RenameState {
  id: string;
  section: Section;
}

/** A session that needs the user stays in the list of sessions. */
const listOf = (section: Section | null) => (section === "needs-you" ? "sessions" : section);

const drawerLabels: Record<Drawer, string> = {
  earlier: "Earlier",
  snoozed: "Snoozed",
  archived: "Archived",
};

function pointAnchor(x: number, y: number): Anchor {
  return { getBoundingClientRect: () => new DOMRect(x, y, 0, 0) };
}

const foldLook = cx(
  "flex h-(--sidebar-row) w-full items-center gap-2 rounded-(--sidebar-radius) px-(--sidebar-pad) text-small text-muted",
  "shrink-0 transition-colors select-none hover:bg-hover hover:text-primary",
);

function FoldFace({ label, count, open }: { label: string; count: number | null; open: boolean }) {
  return (
    <>
      <span className="min-w-0 flex-1 truncate text-left">{label}</span>
      {count !== null && <span className="text-meta">{count}</span>}
      <ChevronRight
        aria-hidden
        className={cx(
          "size-3.5 shrink-0 transition-transform duration-(--motion-panel)",
          open && "rotate-90",
        )}
      />
    </>
  );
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
      className={cx("flex min-h-0 flex-col", !open && "shrink-0")}
    >
      <Collapsible.Trigger className={foldLook}>
        <FoldFace label={label} count={count} open={open} />
      </Collapsible.Trigger>
      <Collapsible.Panel
        data-drawer-panel
        className={cx(
          "h-(--collapsible-panel-height) min-h-0 overflow-x-clip overflow-y-auto overscroll-contain",
          "transition-[height] duration-(--motion-panel) ease-out",
          "data-ending-style:h-0 data-starting-style:h-0",
        )}
      >
        <ul
          ref={listRef}
          aria-label={label}
          className="-mx-(--sidebar-inset) flex flex-col gap-0.5 px-(--sidebar-inset) py-0.5"
        >
          {children}
        </ul>
      </Collapsible.Panel>
    </Collapsible.Root>
  );
}

const groupNames = new Map([
  [workingGroup, "Working"],
  [newGroup, "New"],
  [recentGroup, "Recent"],
]);

const isWorking = (row: Session) => row.state === "working" || !!row.hold;

const noSelection: ReadonlySet<string> = new Set();

/**
  Which sessions show their subagents: those the person opened, and the open session itself until
  a session of another family is opened.
*/
function useExpanded(tree: Families, openId: string | null) {
  const [byPerson, setByPerson] = useState<ReadonlySet<string>>(noSelection);
  const [followed, setFollowed] = useState<{ open: string | null; ids: ReadonlySet<string> }>({
    open: null,
    ids: noSelection,
  });
  if (openId !== null && openId !== followed.open) {
    const eldest = (id: string | null) =>
      id === null ? null : (tree.paths.get(id)?.parents.at(-1)?.id ?? id);
    const same = eldest(openId) === eldest(followed.open);
    setFollowed({ open: openId, ids: new Set([...(same ? followed.ids : []), openId]) });
  }
  const expanded = useMemo(() => new Set([...byPerson, ...followed.ids]), [byPerson, followed]);
  const expand = (id: string, open: boolean) => {
    const without = (ids: ReadonlySet<string>) => new Set([...ids].filter((other) => other !== id));
    setByPerson((before) => (open ? new Set([...before, id]) : without(before)));
    if (!open) setFollowed(({ open: of, ids }) => ({ open: of, ids: without(ids) }));
  };
  return { expanded, byPerson, expand };
}

type LastAction =
  | { action: "suggest"; targets: [ListTarget]; suggested: string; noticeKey?: undefined }
  | {
      action: UndoableAction;
      targets: ListChange[];
      single?: boolean;
      until: number;
      left: number;
      noticeKey?: number;
    };

const undone: Record<UndoableAction, string> = {
  archive: "archived",
  unarchive: "unarchived",
  snooze: "snoozed",
  wake: "woken",
  pin: "pinned",
  unpin: "unpinned",
};

function resultText(action: SelectionAction, count: number, left: number, failed = 0) {
  const what = action === "mark as read" ? "marked as read" : undone[action];
  const sessions = count === 1 && !failed ? "Session" : countSessions(count);
  const done = `${sessions} ${what}${failed ? `, ${failed} failed` : ""}`;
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
    description: `Archiving ${only ? sessionTitle(only) : countSessions(going.length)} also archives all ${only ? "its" : "their"} unarchived subagents. Known unarchived subagents: ${along.size}.${lost ? " Some parent sessions could not be found." : ""} Archiving removes pull request watches. Undo won’t restore them.`,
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
      (!archived.loaded || (archived.more && !archived.full && lastRow === undefined)) &&
      !archived.loading &&
      !blocked
    )
      load();
  }, [load, open, archived, blocked, lastRow]);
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
export { ProjectSessions } from "./ProjectSessions";

export function SessionLists({ fallbackFocus }: { fallbackFocus: () => HTMLElement | null }) {
  const makeFolder = useMakeFolder();
  const source = useSource();
  const desktop = useDesktop();
  const state = useSourceState();
  const now = useMinuteClock();
  const history = useHistory();
  const { state: layout } = useLayout();
  const view = currentView(history);
  const openId = view.kind === "session" ? view.id : null;

  const archived = state?.archived ?? noArchived;
  const archivedCount = state?.archivedCount ?? null;
  const projects = useMemo(
    () => new Map((state?.projects ?? []).map((project) => [project.id, project.name])),
    [state],
  );
  const allRows = loadedRows(state);
  const tree = listFamilies(allRows);
  const owned = families(allRows);
  const sessions = tree.directory;
  const { expanded, byPerson, expand } = useExpanded(tree, openId);
  const [grouping] = useSavedSetting("sidebar.grouping");
  const order = useFolderArrangement();
  const [savedPins] = useSavedSetting(pinSetting);
  const pins = useMemo(() => sessionPins(state, savedPins), [state, savedPins]);
  const [sort] = useSavedSetting("sidebar.sort");
  const [foldAfter] = useSavedSetting("sidebar.foldAfter");
  const [needsYouFirst] = useSavedSetting("sidebar.needsYouFirst");
  const { only, additional: showOnly, isListKnown, clear } = useShowOnly();
  const limits = limited(showOnly);
  const arranged = useMemo(() => {
    const all = arrange(
      ownSessions(state?.sessions).filter(
        (row) => !state?.filter || row.machine === state.filter || row.state === "needs-you",
      ),
      now,
    );
    const shown = (rows: readonly Session[]) =>
      matching(rows, showOnly, { tree, projects, openId });
    return {
      sessions: shown([...all.sessions, ...all["needs-you"]]),
      snoozed: shown(all.snoozed),
    };
  }, [state, now, showOnly, tree, projects, openId]);
  const archivedRows = useMemo(() => {
    const seen = new Set<string>();
    const rows = archived.sessions
      .map((held) => sessions.get(held.id) ?? held)
      .filter((session) => {
        if (seen.has(session.id) || sectionOf(session, now) !== "archived") return false;
        if (ownerOf(session, owned)) return false;
        seen.add(session.id);
        return true;
      });
    return matching(rows, showOnly, { tree, projects, openId });
  }, [archived, sessions, now, showOnly, tree, owned, projects, openId]);
  const working = useMemo(() => arranged.sessions.filter(isWorking), [arranged.sessions]);
  const [rename, setRename] = useState<RenameState | null>(null);
  const [workingExpansion, setWorkingExpansion] = useState<ReadonlyMap<string, boolean> | null>(
    null,
  );
  const workingOnly = workingExpansion !== null;
  if (workingOnly && !working.length && !rename) setWorkingExpansion(null);
  const listed = useMemo(() => {
    const rows = workingOnly
      ? arranged.sessions.filter((row) => row.id === rename?.id || isWorking(row))
      : arranged.sessions;
    return [...rows].sort(pins.compare(sort));
  }, [arranged, sort, workingOnly, rename, pins]);
  const shownExpanded = useMemo(
    () =>
      workingExpansion
        ? new Set(
            listed.filter((row) => workingExpansion.get(row.id) !== false).map((row) => row.id),
          )
        : expanded,
    [workingExpansion, listed, expanded],
  );
  const [unfolded, setUnfolded] = useState<ReadonlySet<string>>(new Set());
  const entries = useMemo(() => {
    const all = joinProjects(state?.projects ?? []);
    const ofProject = new Map(
      all.flatMap((entry) => entry.projects.map(({ id }) => [id, entry.id] as const)),
    );
    for (const row of state?.projects ?? [])
      if (row.withoutFolder) ofProject.set(row.id, withoutFolderGroup);
    return {
      all,
      byId: new Map(all.map((entry) => [entry.id, entry])),
      ofProject,
    };
  }, [state?.projects]);
  const { lists, earlier, unfiltered } = useMemo(() => {
    const build = (rows: readonly Session[], group: string): ListEntry[] =>
      treeLines(rows, tree, expanded, openId).map((line) => ({ kind: "row", line, group }));
    const mainList = (rows: readonly Session[], expandedIds: ReadonlySet<string>) =>
      arrangeList(treeLines(rows, tree, expandedIds, openId), tree, {
        grouping,
        needsYouFirst,
        foldAfter: foldTime(foldAfter),
        now,
        openId,
        unfolded,
        folderRanks: order.ranks,
        orderedPins: pins.ordered,
        projectOf: (id) => entries.ofProject.get(id) ?? id,
      });
    const { entries: main, earlier: quiet } = mainList(listed, shownExpanded);
    return {
      unfiltered: () => {
        const all = arrange(ownSessions(state?.sessions), now);
        const rows = [...all.sessions, ...all["needs-you"]].sort(pins.compare(sort));
        return mainList(rows, expanded).entries;
      },
      lists: {
        sessions: main,
        earlier: quiet.rows,
        snoozed: build(arranged.snoozed, "snoozed"),
        archived: build(archivedRows, "archived"),
      },
      earlier: quiet.count,
    };
  }, [
    listed,
    shownExpanded,
    state?.sessions,
    sort,
    pins,
    grouping,
    needsYouFirst,
    foldAfter,
    now,
    unfolded,
    arranged,
    archivedRows,
    tree,
    expanded,
    openId,
    order.ranks,
    entries.ofProject,
  ]);
  const noneArchived =
    limits &&
    archived.loaded &&
    !archived.more &&
    !archived.failure &&
    !archived.incomplete?.length &&
    !archivedRows.length;
  const has: Record<Drawer, boolean> = {
    earlier: earlier > 0,
    snoozed: arranged.snoozed.length > 0,
    archived:
      !showOnly.waiting &&
      !noneArchived &&
      (archivedRows.length > 0 ||
        (state?.filter !== undefined && archivedCount === null) ||
        (archivedCount ?? 0) > 0),
  };
  const drawers = allDrawers.filter((drawer) => has[drawer]);
  const shownDrawer =
    layout.drawer !== null && drawers.includes(layout.drawer) ? layout.drawer : null;
  const sharedTitles = useMemo(() => {
    const computers = new Map<string, string>();
    const shared = new Set<string>();
    for (const list of [lists.sessions, ...(shownDrawer ? [lists[shownDrawer]] : [])]) {
      for (const entry of list) {
        if (entry.kind !== "row" || !entry.line.row) continue;
        const { label, row } = entry.line;
        if (computers.has(label) && computers.get(label) !== row.machine) shared.add(label);
        computers.set(label, row.machine);
      }
    }
    return shared;
  }, [lists, shownDrawer]);
  const idsOf = (list: readonly ListEntry[]) =>
    list.flatMap((entry) => (entry.kind === "row" && entry.line.row ? [entry.line.row.id] : []));
  const visible = [...idsOf(lists.sessions), ...(shownDrawer ? idsOf(lists[shownDrawer]) : [])];
  const references = new Map<string, SessionSource>();
  for (const row of [
    ...arranged.sessions,
    ...arranged.snoozed,
    ...archivedRows,
    ...(openId && sessions.has(openId) ? [sessions.get(openId)!] : []),
  ]) {
    const path = owned.paths.get(row.id);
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
  const latest = useRef({ visible, sessions, now, tabbable, places: lists.sessions });
  latest.current = { visible, sessions, now, tabbable, places: lists.sessions };

  const loadArchived = useCallback(() => source.loadArchived(), [source]);
  const archivedList = useRef<HTMLUListElement>(null);
  useArchivedPages(
    loadArchived,
    archived,
    shownDrawer === "archived",
    archivedList,
    archivedRows.at(-1)?.id,
  );

  const { notice, busy, run, beginBatch, dismiss } = useSessionActions().rows;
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

  useLayoutEffect(() => {
    if (openId) rowElement(openId)?.scrollIntoView?.({ block: "nearest" });
  }, [openId, rowElement]);

  const openedByKey = useRef<string | null>(null);
  const isOpenUnread = openId !== null && !!sessions.get(openId)?.unread;
  useLayoutEffect(() => {
    if (openId === null || openedByKey.current !== openId || isOpenUnread) return;
    openedByKey.current = null;
    rowElement(openId)?.scrollIntoView?.({ block: "nearest" });
  }, [openId, isOpenUnread, rowElement]);

  const rowHandlers = useRef<RowHandlers | null>(null);
  const giveTitle = useRef<GiveTitle>(() => Promise.resolve(true));
  const handlers = useMemo(() => forwarding(rowHandlers), []);
  useEffect(
    () =>
      provideOpenSessionActions({
        act: (id, action, until, invoker = null) => {
          const session = latest.current.sessions.get(id);
          if (!session) return;
          const section = sectionOf(session, latest.current.now);
          if (action === "archive" || action === "wake" || action === "unarchive")
            handlers.quick(session, section, action);
          else if (action === "pin") handlers.pin(session);
          else if (action === "suggest") handlers.suggest(session);
          else if (until === chooseTime)
            setSnoozing({
              targets: [targetOf(source, session)],
              selected: new Set([session.id]),
              single: true,
              index: latest.current.visible.indexOf(id),
              invoker,
            });
          else if (until !== undefined) handlers.snooze(session, section, until);
        },
      }),
    [handlers, source],
  );

  useEffect(() => provideGiveTitle((...args) => giveTitle.current(...args)), []);

  useEffect(
    () =>
      provideListedRows({
        ids: () =>
          latest.current.places.flatMap((entry) =>
            entry.kind === "row" && entry.line.depth === 0 && entry.line.row
              ? [entry.line.row.id]
              : [],
          ),
        open: (session, onShown) =>
          handlers.open(session, () => {
            openedByKey.current = session.id;
            onShown();
          }),
      }),
    [handlers],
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

  const isShownInProject = (id: string) => {
    const session = latest.current.sessions.get(id);
    return (
      view.kind === "mission" &&
      view.machine === session?.machine &&
      view.id === session.mission?.id &&
      view.thread === session.mission.part
    );
  };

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
    if (isShownInProject(last.id)) return;
    focusTarget(last.id, last.index)?.focus();
  });

  const [menu, setMenu] = useState<MenuState | null>(null);
  const [kept, setKept] = useState<Kept>();
  const [deleting, setDeleting] = useState<MenuState | null>(null);
  const [archive, setArchive] = useState<(ListRequest & { undo?: LastAction }) | null>(null);
  const [snoozing, setSnoozing] = useState<Snoozing | null>(null);
  const renameRef = useRef(rename);
  renameRef.current = rename;

  const currentRoute = (target: ListTarget) => sameRoute(source, target);
  const liveRow = (target: ListTarget) => liveFamily(source, target)?.directory.get(target.id);
  const canDelete = (target: MenuState) => {
    const live = liveRow(target);
    return (
      currentRoute(target) &&
      live?.archivedAt != null &&
      live.archivedAt === target.session.archivedAt &&
      live.title === target.session.title
    );
  };
  if (deleting && !canDelete(deleting)) setDeleting(null);
  const archiveTree = (target: ListTarget) => {
    const live = liveFamily(source, target);
    if (live?.directory.get(target.id)?.archivedAt === null) return live;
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
    return {
      ...targetOf(source, session),
      section,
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
  const [undo, setUndo] = useState<LastAction>();
  if (
    undo?.action === "snooze" &&
    undo.single &&
    undo.targets.every(
      (target) => currentRoute(target) && liveRow(target)?.snoozedUntil !== undo.until,
    )
  )
    setUndo(undefined);
  useEffect(() => {
    if (!undo || archive?.undo === undo) return;
    const timer = setTimeout(() => setUndo(undefined), 8000);
    return () => clearTimeout(timer);
  }, [undo, archive?.undo]);

  const [selection, setSelection] = useState<ReadonlyMap<string, ListTarget>>(() => new Map());
  const [acting, setActing] = useState(false);
  const submitting = useRef(false);
  const selectionAnchor = useRef<string | null>(null);
  const chosen = visible.flatMap((id) => (selection.has(id) ? [sessions.get(id)!] : []));
  const available = chosen.filter((row) => {
    const target = selection.get(row.id)!;
    return availableOn(source, target) && sameRow(target.session, row);
  });
  const eligible = (action: SelectionAction, rows = available) =>
    applicable(action, rows, owned, now, (id) => busy.has(id));
  const offered = {
    pin: eligible("pin"),
    unpin: eligible("unpin"),
    "mark as read": eligible("mark as read"),
    snooze: eligible("snooze"),
    archive: eligible("archive"),
    unarchive: eligible("unarchive"),
    wake: eligible("wake"),
  };
  const selected = new Set(chosen.map((session) => session.id));
  const archiving = coveredBy(offered.archive, owned, selected).size;
  const clearSelection = () => {
    selectionAnchor.current = null;
    setSelection(new Map());
  };
  const chooseRows = (ids: readonly string[]) => {
    setSelection(
      (previous) =>
        new Map(ids.map((id) => [id, previous.get(id) ?? targetOf(source, sessions.get(id)!)])),
    );
  };
  const toggleSelected = (id: string) => {
    selectionAnchor.current = id;
    const ids = new Set(selected);
    if (!ids.delete(id)) ids.add(id);
    chooseRows([...ids]);
  };
  const selectTo = (from: string, to: string) => {
    selectionAnchor.current ??= from;
    chooseRows(rowsBetween(visible, selectionAnchor.current, to));
  };
  const leaveSelection = () => {
    const first = chosen[0];
    const element = document.activeElement;
    if (first && element instanceof HTMLElement && element.closest("[role=toolbar], [role=menu]"))
      focused.current = { id: first.id, element, index: visible.indexOf(first.id) };
    clearSelection();
  };

  const takesOthersAlong = (target: ListTarget) => {
    const live = archiveTree(target);
    return (
      !!live &&
      (live.descendants.get(target.id)?.some((row) => row.archivedAt === null) ||
        live.unresolved.has(target.session.machine))
    );
  };
  async function undoLast(last: LastAction, confirmed = false) {
    if (submitting.current) return;
    if (
      last.action === "unarchive" &&
      !confirmed &&
      asksFirst("archive") &&
      last.targets.some(takesOthersAlong)
    ) {
      setArchive({ targets: last.targets, selected: new Set(), undo: last });
      return;
    }
    submitting.current = true;
    setActing(true);
    setUndo(undefined);
    const batch = beginBatch();
    try {
      let missed = 0;
      if (last.action === "suggest") {
        const [target] = last.targets;
        if (currentRoute(target))
          await batch.run(target.session, "rename", () =>
            target.source.rename(target.id, target.session.title, last.suggested),
          );
      } else {
        missed = await undoList(source, batch, last.action, last.targets, last.until);
      }
      batch.finish(
        missed
          ? `Could not undo ${countSessions(missed)} because ${missed === 1 ? "it changed or is" : "they changed or are"} unavailable.`
          : undefined,
      );
    } finally {
      submitting.current = false;
      setActing(false);
    }
  }

  async function actOnAll(action: SelectionAction, request: ListRequest, until = 0) {
    if (submitting.current) return;
    submitting.current = true;
    setActing(true);
    if (!request.single) leaveSelection();
    const batch = beginBatch();
    try {
      const { targets, selected, single } = request;
      const done = await applyToList(source, batch, action, targets, selected, until, single);
      const count = successful(done);
      const failed = batch.failures.length;
      const left = Math.max(0, selected.size - count - failed);
      const showSummary = failed > 0 || !count || action === "mark as read";
      batch.finish(
        showSummary && (!single || !failed) ? resultText(action, count, left, failed) : undefined,
      );
      if (count && action !== "mark as read")
        setUndo({
          targets: done,
          single,
          action,
          until,
          left,
          noticeKey: failed ? batch.key : undefined,
        });
      return count > 0;
    } finally {
      submitting.current = false;
      setActing(false);
    }
  }
  const submit = (action: SelectionAction, request: ListRequest, until: SnoozeUntil = 0) => {
    if (submitting.current || !request.targets.length) return;
    if (until === chooseTime) {
      setSnoozing({
        ...request,
        index: latest.current.visible.indexOf(request.targets[0]!.id),
        invoker: null,
      });
    } else if (action === "archive") {
      const targets = request.targets.map((target) => planArchive(target, owned));
      const planned = { ...request, targets };
      if (asksFirst("archive") && targets.some(takesOthersAlong)) setArchive(planned);
      else void actOnAll(action, planned);
    } else void actOnAll(action, request, until);
  };
  const pinMoves = usePinMoves(
    source,
    pins,
    shownDrawer === "earlier" ? [...lists.sessions, ...lists.earlier] : lists.sessions,
    (target) =>
      actOnAll("pin", { targets: [target], selected: new Set([target.id]), single: true }),
    rowElement,
    undo?.action === "unpin" || undo?.action === "archive" ? undo.targets : [],
  );
  const perform = (target: ListTarget, action: UndoableAction, until?: SnoozeUntil) =>
    submit(action, { targets: [target], selected: new Set([target.id]), single: true }, until);
  const snoozeChosen = (request: Snoozing, until: number) => {
    setSnoozing(null);
    showSidebar();
    void actOnAll("snooze", request, until);
  };
  const targetsFor = (
    action: SelectionAction,
    rows: Session[],
    bound: ReadonlyMap<string, ListTarget>,
  ) => {
    const targets = rows.map((session) => ({ ...bound.get(session.id)!, session }));
    if (action === "pin") targets.reverse();
    if (action === "unarchive") {
      const depth = (row: ListTarget) => owned.paths.get(row.id)?.parents.length ?? 0;
      targets.sort((a, b) => depth(a) - depth(b));
    }
    return targets;
  };
  const actOnSelection = (action: SelectionAction, until?: SnoozeUntil) =>
    submit(action, { targets: targetsFor(action, offered[action], selection), selected }, until);
  const preview = useActionDrag(
    root,
    (action, ids, first) => {
      if (chosen.length || submitting.current) return;
      const shown = new Set(visible);
      const order = ids.filter((id) => shown.has(id));
      if (!order.includes(first)) return;
      const bound = new Map(order.map((id) => [id, targetOf(source, sessions.get(id)!)]));
      return (end) => {
        if (!order.includes(end)) return;
        const range = rowsBetween(order, first, end);
        const online = range.flatMap((id) => {
          const target = bound.get(id)!;
          return availableOn(source, target) ? [target.session] : [];
        });
        const rows = eligible(action, online);
        const ids =
          action === "archive"
            ? coveredBy(rows, owned, new Set(range))
            : new Set(rows.map((row) => row.id));
        return { action, targets: targetsFor(action, rows, bound), ids };
      };
    },
    ({ action, targets, ids }) => submit(action, { targets, selected: ids }),
  );

  giveTitle.current = async (id, text, expected) => {
    const session = latest.current.sessions.get(id);
    const title = text.trim();
    if (!session || !title || title === expected || title === session.title) return true;
    let conflict = false;
    await run(
      session,
      "rename",
      showingFailure(async () => {
        const result = await source.rename(id, title, expected);
        conflict = !result.ok && result.failure.code === "session_busy";
        return result;
      }),
    );
    return !conflict;
  };

  const startRename = (id: string, section: Section) => {
    if (!busy.has(id)) setRename({ id, section });
  };

  const saveRename = (id: string, section: Section, text: string, expected: string) => {
    const current = renameRef.current;
    if (!current || current.id !== id || listOf(sectionNow(id)) !== listOf(section))
      return Promise.resolve(true);
    return giveTitle.current(id, text, expected);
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

  rowHandlers.current = {
    startPinDrag: (id, event) => pinMoves.start(id, event),
    pinDestination: pinMoves.destination,
    focus: (session, element) => {
      focused.current = {
        id: session.id,
        element,
        index: latest.current.visible.indexOf(session.id),
      };
      setActiveRow(session.id);
    },
    blur: (element, next) => {
      const toRow =
        next instanceof Element &&
        next.closest("li[data-row-item]") !== null &&
        root.current?.contains(next) === true;
      if (!toRow) setActiveRow(null);
      queueMicrotask(() => {
        if (element.isConnected && focused.current?.element === element) {
          focused.current = null;
        }
      });
    },
    toggle: (session, open, next) => {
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
      if (workingExpansion && working.includes(session)) {
        setWorkingExpansion(new Map(workingExpansion).set(session.id, next));
      } else expand(session.id, next);
    },
    suggest: (session) => {
      const target = targetOf(source, session);
      void run(session, "suggest a new name for", async () => {
        const result = await target.source.suggestName(session.id, session.title);
        if (!result.ok) return result;
        if (result.value !== session.title && currentRoute(target))
          setUndo({ targets: [target], action: "suggest", suggested: result.value });
        return { ok: true, value: undefined };
      });
    },
    pin: (session) =>
      perform(targetOf(source, session), session.pinnedAt === null ? "pin" : "unpin"),
    snooze: (session, _section, until) => perform(targetOf(source, session), "snooze", until),
    quick: (session, _section, action) => perform(targetOf(source, session), action),
    canDrop: (session, items) =>
      !!desktop.droppedPath &&
      canDropFiles(source.forMachine?.(session.machine) ?? source, session, items),
    drop: (session, files) => {
      if (!desktop.droppedPath) return;
      handlers.open(session);
      void dropFiles(source.forMachine?.(session.machine) ?? source, session, files);
    },
    open: (session, onShown) => {
      clearSelection();
      openSession(source, session, onShown);
    },
    select: (session, how) =>
      how === "toggle" ? toggleSelected(session.id) : selectTo(openId ?? session.id, session.id),
    contextMenu: (session, section, { x, y }) => openMenu(session, section, pointAnchor(x, y)),
    navigate: (session, key) => navigate(session.id, key),
    rename: (session, section) => startRename(session.id, section),
    menuKey: (session, section, row) => openMenu(session, section, row),
    toggleSelected: (session) => toggleSelected(session.id),
    extendSelection: (session, key) => {
      const next = visible[visible.indexOf(session.id) + (key === "ArrowUp" ? -1 : 1)];
      if (next === undefined) return;
      selectTo(session.id, next);
      rowElement(next)?.focus();
    },
    selectAll: (list) => chooseRows(idsOf(lists[list])),
    clearSelection: () => {
      if (!chosen.length) return false;
      clearSelection();
      return true;
    },
    saveRename: (session, section, text, expected) =>
      saveRename(session.id, section, text, expected),
    cancelRename: (session) => cancelRename(session.id),
  };
  const machineRows = new Map((state?.machines ?? []).map((machine) => [machine.id, machine]));
  const worktreeOf = (session: Session) => folderOwner(session, state?.sessions).worktree;
  const folderIds = (rows: readonly ListEntry[]) =>
    rows.flatMap((entry) =>
      grouping === "project" && entry.kind === "heading" && entries.byId.has(entry.group)
        ? [entry.group]
        : [],
    );
  const draggingSession = useSessionDrag(source);
  const visibleFolders = folderIds(lists.sessions);
  const moves = useFolderMoves(visibleFolders, order, () =>
    limits || workingOnly || state?.filter ? folderIds(unfiltered()) : visibleFolders,
  );
  const heading = (group: string) => {
    if (group === needsYouGroup)
      return (
        <GroupHeading
          key={group}
          end={layout.sidebar && <NextRequest onOpen={clearSelection} onEmpty={focusList} />}
        >
          Needs you
        </GroupHeading>
      );
    if (grouping === "project" && group === withoutFolderGroup)
      return (
        <GroupHeading key={group} drag={draggingSession.heading()}>
          Without a folder
        </GroupHeading>
      );
    const named = groupNames.get(group);
    if (named) return <GroupHeading key={group}>{named}</GroupHeading>;
    const entry = grouping === "project" ? entries.byId.get(group) : undefined;
    if (entry) {
      const isNameShared = entries.all.some(
        (other) => other !== entry && other.name === entry.name,
      );
      return (
        <ProjectGroupHeading
          key={group}
          entry={entry}
          drop={draggingSession.heading(entry)}
          move={moves.heading(group)}
          pinned={order.pinned.ranks.has(group)}
          pinKeys={order.pinned.keys.get(group)}
          machine={
            isNameShared
              ? entry.projects.map(({ machine }) => machineRows.get(machine)?.name).join(" and ")
              : undefined
          }
        />
      );
    }
    const machine = machineRows.get(group);
    if (!machine)
      return (
        <GroupHeading key={group}>
          {grouping === "project" ? "Unknown folder" : <bdi>{group}</bdi>}
        </GroupHeading>
      );
    const summary = directorySummary(machine);
    return (
      <GroupHeading
        key={group}
        icon={<ConnectionIcon machine={machine.id} className="size-3.5" />}
        end={summary.tone !== "connected" && <span className="pe-1.5">{summary.text}</span>}
      >
        <bdi>{machine.name}</bdi>
      </GroupHeading>
    );
  };
  const fold = ({ group, count, open }: Extract<ListEntry, { kind: "fold" }>) => (
    <li key={`earlier:${group}`}>
      <button
        type="button"
        aria-expanded={open}
        className={foldLook}
        onClick={() =>
          setUnfolded((before) => {
            const after = new Set(before);
            if (!after.delete(group)) after.add(group);
            return after;
          })
        }
      >
        <FoldFace label="Earlier" count={count} open={open} />
      </button>
    </li>
  );
  const rows = (list: RowList) =>
    lists[list].map((entry) => {
      if (entry.kind === "heading") return heading(entry.group);
      if (entry.kind === "fold") return fold(entry);
      const { row: session, label, depth, key, expandable, expanded: open, elsewhere } = entry.line;
      if (!session)
        return (
          <li
            key={key}
            style={{ paddingInlineStart: `calc(var(--sidebar-pad) + ${indentOf(depth)}px)` }}
            className="truncate text-small text-muted"
          >
            <bdi>{label}</bdi>
          </li>
        );
      const section = sectionOf(session, now);
      const running = runningBelow(tree, session.id);
      const machine = machineRows.get(session.machine);
      const target = source.forMachine?.(session.machine) ?? source;
      const online = ready(machine?.connection ?? target.getConnection());
      return (
        <ListedRow
          key={key}
          folderDrag={
            grouping === "project" &&
            !chosen.length &&
            !depth &&
            !acting &&
            !busy.has(session.id) &&
            !moving(session) &&
            rename?.id !== session.id
              ? draggingSession.row(session)
              : undefined
          }
          list={list}
          session={session}
          label={label}
          depth={depth}
          expandable={expandable}
          open={
            open &&
            (!elsewhere ||
              (workingExpansion && list === "sessions"
                ? workingExpansion.get(session.id) === true
                : byPerson.has(session.id)))
          }
          elsewhere={elsewhere}
          running={running.length}
          below={tree.descendants.get(session.id)?.length ?? 0}
          waiting={waitingBelow(running)}
          section={section}
          project={projects.get(session.project) ?? "Unknown folder"}
          machine={machine}
          facts={facts.get(session.id)}
          worktree={worktreeOf(session)}
          showComputer={
            (depth > 0 && !!session.startedOn) ||
            (sharedTitles.has(label) && entry.group !== session.machine)
          }
          showFolder={
            depth === 0 &&
            !(grouping === "project" && entry.group === entries.ofProject.get(session.project))
          }
          now={now}
          current={session.id === openId}
          selected={selection.has(session.id)}
          tabbable={session.id === tabbable}
          renaming={rename?.id === session.id && listOf(rename.section) === listOf(section)}
          actions={online && !moving(session) && rename?.id !== session.id && !chosen.length}
          busy={acting || busy.has(session.id)}
          canArchive={
            section === "archived"
              ? eligible("unarchive", [session]).length > 0
              : section === "sessions" && eligible("archive", [session]).length > 0
          }
          preview={preview?.ids.has(session.id) ? preview.action : undefined}
          canDragPin={pinMoves.canDrag(session.id)}
          pinTarget={!!pinMoves.destination(session.id)}
          pinLine={pinMoves.line?.id === session.id ? pinMoves.line : undefined}
          pinning={pinMoves.pinning}
          handlers={handlers}
        />
      );
    });

  function focusList() {
    const { tabbable: row } = latest.current;
    ((row !== undefined ? rowElement(row) : null) ?? fallbackFocus())?.focus();
  }
  const dismissNotice = () => {
    dismiss();
    focusList();
  };
  const confirming = archive?.targets.flatMap((target) => {
    const live = archiveTree(target);
    const session = live?.directory.get(target.id);
    return live && session ? [{ target, live, session }] : [];
  });
  if (archive && !confirming?.length) setArchive(null);
  const { shown: card, stay, leave } = useHoverCard(root);
  const { facts, look: lookUp } = useSessionFacts();
  const cardSession = card
    ? (sessions.get(card.id) ?? archivedRows.find((row) => row.id === card.id))
    : undefined;
  const cardRunning = cardSession ? runningBelow(tree, cardSession.id) : [];
  const latestCard = useRef(cardSession);
  latestCard.current = cardSession;
  const cardId = card?.id;
  useEffect(() => {
    const session = latestCard.current;
    if (cardId && session) lookUp(source.forMachine?.(session.machine) ?? source, session);
  }, [cardId, source, lookUp]);
  const drawerCounts: Record<Drawer, number | null> = {
    earlier,
    snoozed: arranged.snoozed.length,
    archived: limits ? null : archivedCount,
  };
  const menuSession = menu ? (sessions.get(menu.id) ?? menu.session) : null;

  return (
    <div
      ref={root}
      className="flex min-h-0 flex-1 flex-col [container-type:size]"
      onKeyDown={(event) => {
        if (
          event.defaultPrevented ||
          !(event.target instanceof Element) ||
          !event.currentTarget.contains(event.target) ||
          event.target.closest("input, textarea, [contenteditable], [role=textbox]")
        )
          return;
        if (
          event.altKey &&
          !event.ctrlKey &&
          !event.metaKey &&
          !event.shiftKey &&
          (event.key === "ArrowUp" || event.key === "ArrowDown")
        ) {
          const id = event.target.closest<HTMLElement>("button[data-row-id]")?.dataset.rowId;
          const move = id && pinMoves.directions(id);
          if (id && move) {
            event.preventDefault();
            if (!acting && !busy.has(id)) move(event.key === "ArrowUp" ? -1 : 1)?.();
          }
          return;
        }
        if (
          !undo ||
          event.altKey ||
          event.shiftKey ||
          !(event.ctrlKey || event.metaKey) ||
          event.key.toLowerCase() !== "z"
        )
          return;
        event.preventDefault();
        if (!event.repeat) void undoLast(undo);
      }}
    >
      {[...references].map(([id, target]) => (
        <ParentReference key={id} id={id} source={target} />
      ))}
      <div className="mx-(--sidebar-inset) flex h-7 shrink-0 items-center justify-between border-t border-line-strong/50 px-(--sidebar-pad) text-small text-muted">
        <h2 className="font-medium">Sessions</h2>
        {working.length > 0 && (
          <button
            type="button"
            aria-pressed={workingOnly}
            className="flex h-6 items-center gap-1 rounded-row px-1.5 hover:bg-hover hover:text-primary aria-pressed:bg-fill-strong aria-pressed:text-primary"
            onClick={() => setWorkingExpansion(workingOnly ? null : new Map())}
          >
            <span className="tabular-nums">{working.length}</span> working
          </button>
        )}
      </div>
      <ShownOnly
        only={only}
        onClear={() => {
          fallbackFocus()?.focus();
          clear();
        }}
      />
      {grouping === "project" && order.failure && (
        <p role="alert" className="px-(--sidebar-pad) text-small text-error">
          {order.failure}
        </p>
      )}
      {pinMoves.failure && (
        <p role="alert" className="px-(--sidebar-pad) text-small text-error">
          {pinMoves.failure}
        </p>
      )}
      {pinMoves.first && (
        <div
          {...pinMoves.destination("")}
          className={cx(
            "mx-(--sidebar-inset) rounded-row border border-dashed border-accent py-3 text-center text-small text-accent",
            pinMoves.line && "bg-accent-soft",
          )}
        >
          Drop here to pin
        </div>
      )}
      <div className="session-lists flex min-h-0 flex-1 flex-col">
        <ScrollArea className="min-h-0 flex-1">
          {/* The scroll content is as wide as its widest child. Containment keeps a long title
              from widening it, so the title is cut instead. */}
          <div className="[contain:inline-size]">
            {limited(only) && isListKnown && !listed.length && (
              <p className="px-(--sidebar-inset) py-1 ps-[calc(var(--sidebar-inset)+var(--sidebar-pad))] text-small text-muted">
                No session matches.
              </p>
            )}
            {lists.sessions.length > 0 ? (
              <ul aria-label="Sessions" className="flex flex-col px-(--sidebar-inset) pb-2">
                {moves.withLine(rows("sessions"), lists.sessions)}
              </ul>
            ) : null}
          </div>
        </ScrollArea>
        {drawers.length > 0 ? (
          <div
            data-drawers
            className="mx-(--sidebar-inset) flex max-h-[50cqh] shrink-0 flex-col gap-0.5 border-t border-line-strong/50 py-1.5 [@media(max-height:780px)]:gap-0 [@media(max-height:780px)]:py-0.5 [@media(max-height:780px)]:[--sidebar-row:1.5rem]"
          >
            {drawers.map((drawer) => (
              <DrawerPart
                key={drawer}
                drawer={drawer}
                count={drawerCounts[drawer]}
                open={shownDrawer === drawer}
                {...(drawer === "archived" && {
                  onOpen: () => {
                    if (!archived.loaded) loadArchived();
                  },
                  listRef: archivedList,
                })}
              >
                {rows(drawer)}
                {drawer === "archived" && !!archived.incomplete?.length && (
                  <li className="px-2 text-muted">
                    Partial results. Incomplete on {archived.incomplete.join(", ")}.
                  </li>
                )}
                {drawer === "archived" && (
                  <ArchivedEnd archived={archived} onRetry={() => source.loadArchived(true)} />
                )}
              </DrawerPart>
            ))}
          </div>
        ) : null}
      </div>
      {chosen.length > 0 && (
        <SelectionBar
          count={chosen.length}
          archiving={archiving}
          applicable={offered}
          busy={acting}
          act={actOnSelection}
          onClear={leaveSelection}
        />
      )}
      {undo &&
        (!undo.noticeKey || undo.noticeKey !== notice?.key) &&
        (undo.action !== "suggest" || undo.targets.some(currentRoute)) && (
          <div
            role="status"
            className="mx-2 flex items-center justify-between rounded-row bg-fill px-2 py-1 text-small"
          >
            <span className="min-w-0">
              {undo.action === "suggest"
                ? "Session renamed"
                : resultText(undo.action, successful(undo.targets), undo.left)}
            </span>
            <Button disabled={acting} onClick={() => void undoLast(undo)}>
              Undo
            </Button>
          </div>
        )}
      {makeFolder.dialog}
      <ActionNotice notice={notice} onTimeout={dismiss} onDismiss={dismissNotice}>
        {undo?.noticeKey && undo.noticeKey === notice?.key && (
          <Button disabled={acting} onClick={() => void undoLast(undo)}>
            Undo
          </Button>
        )}
      </ActionNotice>
      {deleting && (
        <DeleteSession
          target={deleting}
          cancel={() => setDeleting(null)}
          confirm={(deleteFiles, removeWorktree) => {
            setDeleting(null);
            if (!canDelete(deleting)) return;
            if (undo?.targets.some((target) => target.id === deleting.id)) setUndo(undefined);
            void run(deleting.session, "delete", async () => {
              const { source: owner, id } = deleting;
              const result = await (removeWorktree
                ? owner.deleteSession(id, undefined, removeWorktree)
                : deleteFiles
                  ? owner.deleteSession(id, true)
                  : owner.deleteSession(id));
              if (!result.ok) return result;
              const left = keptAfter(result.value, deleteFiles);
              if (left) setKept(left);
              return ok(undefined);
            });
          }}
        />
      )}
      {snoozing && (
        <SnoozeDialog
          count={snoozing.targets.length}
          close={() => setSnoozing(null)}
          snooze={(until) => snoozeChosen(snoozing, until)}
          finalFocus={() => {
            const { invoker, targets: asked, index } = snoozing;
            if (invoker?.isConnected && !invoker.closest("[inert]")) return invoker;
            return focusTarget(asked[0]!.id, index) ?? true;
          }}
        />
      )}
      {kept && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) setKept(undefined);
          }}
          title={kept.title}
          description={kept.description}
          footer={<Button onClick={() => setKept(undefined)}>Close</Button>}
        >
          <p className="font-code wrap-anywhere select-text">
            <PathText text={kept.path} />
          </p>
          {kept.message && (
            <p className="wrap-anywhere">
              <PathText text={kept.message} />
            </p>
          )}
        </Dialog>
      )}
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
                  if (archive.undo) void undoLast(archive.undo, true);
                  else void actOnAll("archive", archive);
                }}
              >
                Archive
              </Button>
            </>
          }
        />
      )}
      {card && cardSession && !rename && (
        <SessionCard
          shown={card}
          onStay={stay}
          onLeave={leave}
          session={cardSession}
          project={projects.get(cardSession.project) ?? "Unknown folder"}
          machine={machineRows.get(cardSession.machine)}
          facts={facts.get(cardSession.id)}
          worktree={worktreeOf(cardSession)}
          time={rowTime(cardSession, sectionOf(cardSession, now), now)}
          running={cardRunning.length}
          subagents={tree.descendants.get(cardSession.id)?.length ?? 0}
          waiting={waitingBelow(cardRunning)}
        />
      )}
      {menu && menuSession ? (
        <AnchoredMenu
          open={menuOpen}
          anchor={menu.anchor}
          onClose={() => setMenu((current) => (current ? { ...current, open: false } : null))}
          finalFocus={() =>
            menu.renaming ||
            folderPickerOpen() ||
            document.activeElement?.closest('[role="dialog"]')
              ? false
              : (focusTarget(menu.id, menu.index) ?? true)
          }
        >
          {chosen.length > 1 && selection.has(menu.id) ? (
            <SelectionMenuItems
              count={chosen.length}
              archiving={archiving}
              applicable={offered}
              busy={acting}
              act={actOnSelection}
            />
          ) : (
            <RowMenuItems
              onMakeFolder={makeFolder.show}
              session={menuSession}
              section={menu.section}
              renameKey="F2"
              pinMoves={pinMoves.menu(menu.id, acting || busy.has(menu.id))}
              source={menu.source}
              busy={acting || busy.has(menuSession.id)}
              invoker={() => focusTarget(menu.id, menu.index)}
              snooze={(until) => perform({ ...menu, session: menuSession }, "snooze", until)}
              run={(action, call) => {
                if (!currentRoute(menu)) return;
                if (
                  action === "archive" ||
                  action === "unarchive" ||
                  action === "wake" ||
                  action === "pin" ||
                  action === "unpin"
                )
                  return perform({ ...menu, session: menuSession }, action);
                void run(menuSession, action, call);
              }}
              onDelete={() => setDeleting(menu)}
              onRename={() => {
                setMenu({ ...menu, open: false, renaming: true });
                startRename(menu.id, menu.section);
              }}
              enter={(onShown) => {
                clearSelection();
                openSession(source, menuSession, onShown);
              }}
            />
          )}
        </AnchoredMenu>
      ) : null}
    </div>
  );
}
