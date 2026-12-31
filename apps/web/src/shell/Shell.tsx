import { releaseKind } from "../../../../scripts/release-manifest";
import { MoveDialogs } from "../session-move";
import { AwayBar, composerOf, focusComposer, useAsk } from "../composer";
import { UsageWorkspace } from "../usage";
import { useFocusAfterSettings } from "./focus-after-settings";
import { overlayOpen } from "./overlays";
import { arrangementFor, setToolsWidthFor } from "./tool-tabs";
import {
  changeProjectPaneShare,
  projectOverlay,
  setToolsWide,
  uncoverChat,
  useFullScreenDialogOpen,
  useProjectPane,
  useToolsWide,
} from "../layout";
import { Forge, type ForgeNavigation } from "../forge";
import { AutomationOf, runWords, useOpenRuns } from "../schedules";
import { SchedulesView } from "../schedules/SchedulesView";
import {
  type DrawThread,
  FileBesideChat,
  MissionMenu,
  MissionOf,
  MissionsPage,
  MissionView,
  MissionTitle,
  MovesIntoProjects,
  NewProject,
  ProjectLinks,
  ProjectPane,
  ProjectSettings,
  SidebarMissions,
  ThreadPageItem,
  useHasMission,
  useMissionsNeedPerson,
  useWaitsInMission,
} from "../missions";
import { AllCloneNotices, RelocateFolder } from "../projects";
import { observe, useWaitingUpdate } from "../update";
import { TerminalPane, TerminalCommands } from "../terminals";
import { useFolderCommands } from "../commands";
import { WorktreeDialogs } from "../worktrees/SessionWorktree";
import { PageProvider } from "../pages/PageProvider";
import type { DesktopPages } from "../pages/desktop";
import { Button } from "@base-ui/react/button";
import {
  ChartColumn,
  ArrowLeft,
  ArrowRight,
  FolderPlus,
  PanelBottom,
  PanelLeft,
  PanelRight,
  Search,
  Settings,
  Plus,
} from "lucide-react";
import { Activity, useEffect, useLayoutEffect, useRef, type ReactNode } from "react";
import { commandById, runCommand } from "../commands/registry";
import { ConnectionButton, useDesktop } from "../connection";
import { Badge } from "../ui/Badge";
import type { DesktopWindow } from "../desktop/desktop";
import { FirstConnection } from "../machines/ConnectionDialog";
import { useMachines } from "../machines/context";
import {
  canGoBack,
  canGoForward,
  currentView,
  getHistory,
  subscribeHistory,
  seenView,
  workingView,
  useHistory,
  showView,
  type View,
} from "../history/history";
import {
  bottomHeights,
  getLayout,
  paneSizes,
  panesInMenu,
  projectPaneSize,
  projectSide,
  sheetGap,
  closeSidebarOver,
  sidebarOverlay,
  sidebarShown,
  toolsOverlay,
  toolsSide,
  setBottomHeight,
  setSidebarWidth,
  setToolsWidth,
  sidebarWidths,
  toggleTools,
  toolsWidths,
  useLayout,
} from "../layout/layout";
import { PageTitle, useHeaderPlaces } from "./PageHeader";
import { NewSessionView } from "../new-session/NewSessionView";
import { StartsMark, useUnseenStarts } from "../new-session";
import { NextRequest } from "../requests/NextRequest";
import {
  isWithoutFolder,
  projectName,
  useSource,
  SourceProvider,
  families,
  ownerOf,
  projectKey,
  TakeableConversations,
  threadOf,
  wantedThreadFocus,
  type SessionSource,
  useSourceState,
  type Session,
} from "../sessions";
import { ProjectPage } from "../project-page";
import { showProject } from "../projects";
import { HeaderTitle } from "../sessions";
import { ProjectSessions, SessionLists } from "../sessions/SessionLists";
import { SessionMenu } from "../sessions/SessionMenu";
import { manualWidth } from "../ui/size";
import { cx, openInSidebar } from "../ui/classes";
import { IconButton } from "../ui/IconButton";
import { KeyHint } from "../ui/KeyHint";
import { Marked } from "../ui/Mark";
import { noteReturnedFocus } from "../ui/returned-focus";
import { ResizeHandle } from "../ui/ResizeHandle";
import { comingSoon } from "./coming-soon";
import { GettingStarted } from "../start";
import { HelpDialogs, HelpMenu } from "../help/HelpMenu";
import { Bots } from "./Bots";
import { SessionView } from "./SessionView";
import { JoinedNotice, MetNotice, UnsavedNotice, useSavedSetting } from "../saved-settings";
import { SortFilterButton } from "../sidebar-filter";
import { SidebarNavigation } from "./SidebarNavigation";
import { ToolsPane } from "./ToolsPane";
import { takeQuietOpening, toolsPaneFits } from "./tools-tab";
import { usePanelTransition } from "./usePanelTransition";
import { WindowControls } from "./WindowControls";

type Toggle = "sidebar" | "tools" | "project" | "bottom";

const toggleCommands: Record<Toggle, string> = {
  sidebar: "layout.sidebar",
  tools: "layout.tools",
  project: "layout.tools",
  bottom: "layout.bottom",
};

let pendingFocus: Toggle | null = null;

function closeOverTools() {
  pendingFocus = "tools";
  toggleTools();
}

function useLeaveOnEscape(over: boolean, leave: () => void) {
  useEffect(() => {
    if (!over) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented && !overlayOpen()) {
        event.preventDefault();
        leave();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [over, leave]);
}

function Scrim({ onClose, className }: { onClose: () => void; className: string }) {
  return (
    <div
      aria-hidden
      data-scrim
      className={cx("absolute inset-0 bg-backdrop", className)}
      onClick={onClose}
    />
  );
}

function RegionToggle({
  region,
  label,
  icon,
  shown,
  unavailable,
}: {
  region: Toggle;
  label: string;
  icon: ReactNode;
  shown: boolean;
  unavailable?: string;
}) {
  useSavedSetting("keyboard.shortcuts");
  const command = commandById(toggleCommands[region]);
  if (unavailable)
    return (
      <IconButton
        label={label}
        icon={icon}
        tooltip={unavailable}
        disabled
        focusableWhenDisabled
        data-toggle={region}
      />
    );
  function toggle() {
    const active = document.activeElement;
    if (active instanceof HTMLElement && active.dataset.toggle === region) {
      pendingFocus = region;
    }
    runCommand(command);
  }
  return (
    <IconButton
      label={label}
      icon={icon}
      shortcut={command.shortcut}
      {...(region === "sidebar"
        ? { "aria-pressed": shown, onClick: toggle }
        : { pressed: shown, onPressedChange: toggle })}
      data-toggle={region}
    />
  );
}

/** The way to the sidebar while that is hidden, which also says what nothing else then shows. */
function HiddenSidebarToggle({ view }: { view: View }) {
  const run = useOpenRuns(view).run?.state === "needs-you";
  const mission = useMissionsNeedPerson();
  const waits = run || mission;
  return (
    <RegionToggle
      region="sidebar"
      label={
        run
          ? `Sidebar, ${runWords["needs-you"]}`
          : mission
            ? "Sidebar, A project needs you"
            : "Sidebar"
      }
      icon={
        <Marked tone={waits ? "asks" : undefined}>
          <PanelLeft />
        </Marked>
      }
      shown={false}
    />
  );
}

interface ShownProject {
  view: Extract<View, { kind: "mission" }>;
  /** Whether its pane is on the screen. */
  shown: boolean;
  /** Whether the window shows either the chat or the pane. */
  narrow: boolean;
}

/** The way to the pane of a project, which says what waits there while it is not on the screen. */
function ProjectPaneToggle({ view, shown, narrow }: ShownProject) {
  const { forPerson, hasNews } = useWaitsInMission(view.machine, view.id);
  const waits = shown ? undefined : forPerson ? "asks" : hasNews ? "accent" : undefined;
  const words = { asks: `, ${forPerson} for you`, accent: ", something new" };
  return (
    <RegionToggle
      region="project"
      label={shown && narrow ? "Show the chat" : `Project pane${waits ? words[waits] : ""}`}
      icon={
        <Marked tone={waits}>
          <PanelRight />
        </Marked>
      }
      shown={shown}
    />
  );
}

function TopBar({
  desktop,
  className,
  children,
}: {
  desktop: boolean;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div
      data-drag-region={desktop ? "" : undefined}
      className={cx(
        "flex h-(--bar-height) shrink-0 items-center gap-1 px-(--bar-inset)",
        className,
      )}
    >
      {children}
    </div>
  );
}

function Region({
  as: Tag,
  region,
  label,
  shown,
  axis,
  size,
  className,
  sheet = false,
  fill = false,
  place,
  children,
}: {
  as: "aside" | "section";
  region: Toggle;
  label: string;
  shown: boolean;
  axis: "width" | "height";
  size: number;
  className?: string;
  /** Lies as a sheet of its own, with the gap to its neighbour in front of it. */
  sheet?: boolean;
  /** Takes all the room its row leaves. */
  fill?: boolean;
  /** The page it belongs to. Going to another one shows and hides it without a movement. */
  place?: string;
  children: ReactNode;
}) {
  const animating = usePanelTransition(shown, place);
  const wide = axis === "width";
  const room = sheet ? size + sheetGap : size;
  return (
    <Tag
      data-region={region}
      aria-label={label}
      aria-hidden={shown ? undefined : true}
      inert={!shown}
      style={fill ? undefined : wide ? { width: shown ? room : 0 } : { height: shown ? room : 0 }}
      className={cx(
        "shrink-0 overflow-hidden",
        wide ? "h-full" : "w-full",
        fill && "min-w-0 flex-1",
        !shown && "invisible",
        animating &&
          !fill &&
          "transition-[width,height,visibility] duration-(--motion-panel) ease-out",
      )}
    >
      <div
        style={fill ? undefined : wide ? { width: room } : { height: room }}
        className={cx(
          "flex flex-col",
          wide ? "h-full" : "w-full",
          fill && "w-full",
          sheet && !fill && (wide ? "pl-2" : "pt-2"),
          className,
        )}
      >
        {sheet ? (
          <div className="sheet bg-sheet flex min-h-0 flex-1 flex-col">{children}</div>
        ) : (
          children
        )}
      </div>
    </Tag>
  );
}

function ControlCluster({
  tools,
  toolsFit,
  small,
  inMenu,
  bottom,
  desktopWindow,
  project,
}: {
  tools: boolean;
  toolsFit: boolean;
  /** Leaves out the tools button where it does nothing. */
  small: boolean;
  /** Whether the menu of the session or project holds the buttons of the panes. */
  inMenu: boolean;
  bottom: boolean;
  desktopWindow?: DesktopWindow;
  /** The project whose pane takes the place of the tools pane. */
  project: ShownProject | null;
}) {
  const commands = useFolderCommands();
  return (
    <div className="flex shrink-0 items-center gap-1">
      {!inMenu && (
        <>
          <RegionToggle region="bottom" label="Bottom pane" icon={<PanelBottom />} shown={bottom} />
          {!bottom && <TerminalCommands commands={commands} />}
          {!project && (toolsFit || !small) && (
            <RegionToggle
              region="tools"
              label="Tools pane"
              icon={<PanelRight />}
              shown={tools}
              unavailable={toolsFit ? undefined : "The tools pane is for sessions"}
            />
          )}
        </>
      )}
      {project && <ProjectPaneToggle {...project} />}
      {desktopWindow ? (
        <>
          <div aria-hidden className="mx-1 w-px" />
          <WindowControls window={desktopWindow} />
        </>
      ) : null}
    </div>
  );
}

function HistoryButtons() {
  useSavedSetting("keyboard.shortcuts");
  useHistory();
  const back = commandById("history.back");
  const forward = commandById("history.forward");
  return (
    <div className="flex shrink-0 items-center gap-1">
      <IconButton
        label={back.title}
        icon={<ArrowLeft />}
        shortcut={back.shortcut}
        disabled={!canGoBack()}
        focusableWhenDisabled
        onClick={() => runCommand(back)}
      />
      <IconButton
        label={forward.title}
        icon={<ArrowRight />}
        shortcut={forward.shortcut}
        disabled={!canGoForward()}
        focusableWhenDisabled
        onClick={() => runCommand(forward)}
      />
    </div>
  );
}

function Sidebar({ desktop, shown }: { desktop: boolean; shown: boolean }) {
  useSavedSetting("keyboard.shortcuts");
  const palette = commandById("palette.open");
  const settings = commandById("settings.open");
  const addProject = commandById("project.add");
  const newSession = commandById("session.new");
  const notStarted = useUnseenStarts();
  const view = seenView(useHistory());
  const usage = view.kind === "usage";
  const update = useWaitingUpdate();
  const search = useRef<HTMLButtonElement>(null);
  const version: unknown = useDesktop().app?.version ?? import.meta.env.VITE_NIGHTLY_VERSION;
  const nightly = typeof version === "string" && releaseKind(version) === "nightly";
  return (
    <>
      <TopBar
        desktop={desktop}
        className={cx(
          "box-content pt-2 [@media(max-height:780px)]:h-10 [@media(max-height:780px)]:pt-1",
          nightly &&
            "flex-nowrap @max-[19em]/sidebar:gap-0 @max-[19em]/sidebar:px-1 @max-[19em]/sidebar:[--icon-button-size:24px]",
        )}
      >
        <RegionToggle region="sidebar" label="Sidebar" icon={<PanelLeft />} shown={shown} />
        <Button
          title="Home"
          onClick={() => runCommand(newSession)}
          className={cx(
            "rounded-row py-1 font-semibold hover:bg-hover",
            nightly
              ? "flex shrink-0 items-center gap-1.5 px-1 text-ui @max-[19em]/sidebar:gap-1 @max-[19em]/sidebar:px-0 @max-[19em]/sidebar:text-small @max-[15.5em]/sidebar:[--ui-scale:1]"
              : "min-w-0 truncate px-1 text-ui",
          )}
        >
          Whaleshark{" "}
          {nightly && (
            <span className="rounded-full bg-accent-soft px-1.5 py-0.5 text-micro text-accent">
              Nightly
            </span>
          )}
        </Button>
        <div className="min-w-0 flex-1" />
        <HistoryButtons />
      </TopBar>
      <div className="mx-(--sidebar-inset) mb-0.5 flex shrink-0 flex-wrap items-center gap-1">
        <Button
          aria-label={notStarted ? `${newSession.title}, ${notStarted}` : newSession.title}
          title={
            (newSession.shortcut
              ? `${newSession.title} (${newSession.shortcut})`
              : newSession.title) + (notStarted ? `, ${notStarted}` : "")
          }
          onClick={() => runCommand(newSession)}
          className={cx(
            "@container flex h-9 min-w-[7.5em] flex-1 items-center gap-1.5 rounded-full border border-line bg-control px-1.5",
            "text-left text-ui font-medium text-primary transition-colors hover:bg-control-hover",
            "[&_svg]:size-(--sidebar-icon) [&_svg]:shrink-0",
          )}
        >
          <Plus className="@max-[8em]:hidden" />
          <span className="flex h-full min-w-0 flex-1 flex-wrap items-center gap-x-1.5 overflow-hidden">
            <span className="flex h-full shrink-0 items-center whitespace-nowrap">
              {newSession.title}
            </span>
            {notStarted ? (
              <StartsMark label={notStarted} />
            ) : (
              newSession.shortcut && (
                <KeyHint className="ml-auto h-full bg-transparent px-0">
                  {newSession.shortcut}
                </KeyHint>
              )
            )}
          </span>
        </Button>
        <div className="ml-auto flex items-center gap-1">
          <IconButton
            label="Add folder"
            icon={<FolderPlus />}
            onClick={() => runCommand(addProject)}
          />
          <IconButton
            ref={search}
            label="Search"
            aria-haspopup="dialog"
            icon={<Search />}
            shortcut={palette.shortcut}
            onClick={() => runCommand(palette)}
          />
          <SortFilterButton />
        </div>
      </div>
      <SidebarNavigation view={view} />
      <SidebarMissions view={view} />
      <SessionLists fallbackFocus={() => search.current} />
      <div className="mx-2 flex max-h-72 shrink-0 flex-col gap-2 overflow-y-auto not-empty:mb-2">
        <AllCloneNotices />
      </div>
      <JoinedNotice />
      <MetNotice />
      <div className="flex h-11 shrink-0 items-center gap-1 px-(--bar-inset) [@media(max-height:780px)]:h-9">
        <IconButton
          label={update ? `Settings, ${update.words}` : "Settings"}
          icon={
            <Marked tone={update?.tone}>
              <Settings />
            </Marked>
          }
          aria-current={view.kind === "settings" ? "page" : undefined}
          className={view.kind === "settings" ? openInSidebar + " text-primary!" : undefined}
          shortcut={settings.shortcut}
          onClick={() => runCommand(settings)}
        />
        <ConnectionButton />
        <IconButton
          label="Usage"
          icon={<ChartColumn />}
          aria-current={usage ? "page" : undefined}
          className={cx("mr-auto", usage && openInSidebar + " text-primary!")}
          onClick={() => showView({ kind: "usage" })}
        />
        <HelpMenu />
      </div>
    </>
  );
}

function useShownSession(view: View) {
  const state = useSourceState();
  if (view.kind !== "session") return null;
  const session = state?.sessions.find((candidate) => candidate.id === view.id);
  return session
    ? {
        session,
        project: isWithoutFolder(state, session.project)
          ? "No folder"
          : projectName(state, session.project),
        owner: ownerOf(session, families(state?.sessions)),
      }
    : null;
}

/** The menu in the header, of what the view shows. */
function ViewMenu({ children }: { children?: ReactNode }) {
  if (seenView(useHistory()).kind === "mission") return <MissionMenu>{children}</MissionMenu>;
  return (
    <SessionMenu>
      <ThreadPageItem />
      {children}
    </SessionMenu>
  );
}

const headerColumns: Partial<Record<View["kind"], string>> = {
  new: "basis-[712px] px-2.5",
  project: "basis-[712px] px-6",
  missions: "basis-240 px-3.5",
  usage: "basis-372 px-6.5",
  session: "conversation-column basis-full px-[calc(16px-1.5*var(--spacing))]",
};

function viewTitle(view: Exclude<View, { kind: "project" }>): ReactNode {
  switch (view.kind) {
    case "forge":
      return "Forge";
    case "webhooks":
      return "Webhooks";
    case "schedules":
      return "Automations";
    case "missions":
      return "Projects";
    case "mission":
      return <MissionTitle view={view} />;
    case "settings":
      return "Settings";
    case "usage":
      return "Usage";
    case "coming-soon":
      return comingSoon[view.feature].name;
    case "new":
      return view.automation ? "New automation" : "New session";
    case "start":
    case "session":
      return "New session";
  }
}

function useFocusRescue(
  root: React.RefObject<HTMLDivElement | null>,
  state: Record<Toggle, boolean>,
  sidebarOver: boolean,
) {
  const { sidebar, tools, project, bottom } = state;
  const held = useRef<Toggle>(undefined);
  useEffect(() => {
    const note = ({ target }: FocusEvent) => {
      const toggle = target instanceof HTMLElement ? target.dataset.toggle : undefined;
      held.current = toggle as Toggle | undefined;
    };
    // A button that moves to another bar loses the focus while React still changes the page.
    const forget = () =>
      queueMicrotask(() => {
        if (document.activeElement === document.body) held.current = undefined;
      });
    document.addEventListener("focusin", note);
    document.addEventListener("focusout", forget);
    return () => {
      document.removeEventListener("focusin", note);
      document.removeEventListener("focusout", forget);
    };
  }, []);
  useLayoutEffect(() => {
    const active = document.activeElement;
    const lost = active === document.body ? held.current : undefined;
    const pending = pendingFocus ?? (sidebarOver ? "sidebar" : null) ?? lost;
    pendingFocus = null;
    const hidden = active?.closest("[inert][data-region]");
    const region = hidden ? (hidden.getAttribute("data-region") as Toggle) : pending;
    if (!root.current || !region) return;
    const seen = (selector: string) =>
      [...root.current!.querySelectorAll<HTMLElement>(selector)].find(
        (element) => !element.closest("[inert]"),
      );
    const toggle =
      seen(`[data-toggle="${region}"]`) ??
      seen("[data-session-menu]") ??
      (region === "bottom" ? seen("[data-thread-menu]") : undefined);
    if (!toggle || toggle === active) return;
    noteReturnedFocus(toggle);
    toggle.focus();
    const pane = toggle.closest("[data-region]");
    if (!pane || document.activeElement === toggle) return;
    const focusOnceSeen = () => {
      if (document.activeElement === document.body) toggle.focus();
    };
    pane.addEventListener("transitionend", focusOnceSeen, { once: true });
    return () => pane.removeEventListener("transitionend", focusOnceSeen);
  }, [root, sidebar, tools, project, bottom, sidebarOver]);
}

function AskingTerminals({ session }: { session: Session | null }) {
  return (
    <TerminalPane
      session={session}
      commands={useFolderCommands()}
      ask={useAsk(session)}
      RelocateFolder={RelocateFolder}
    />
  );
}

const drawAs =
  (as: "chat" | "thread"): DrawThread =>
  (session, visible, inPlaceOfComposer) => (
    <SessionView
      key={session.id}
      session={session}
      visible={visible}
      as={as}
      inPlaceOfComposer={inPlaceOfComposer}
    />
  );
const drawChat = drawAs("chat");
const drawThread = drawAs("thread");

export function Shell({
  settings,
  forge,
  gitFor,
  directory,
  desktopWindow,
  pages,
}: {
  settings: ReactNode;
  forge?: ForgeNavigation;
  gitFor?: (machine: string) => import("../git/source").GitSource;
  directory?: SessionSource;
  desktopWindow?: DesktopWindow;
  pages?: DesktopPages;
}) {
  const { state, window } = useLayout();
  const [needsYouFirst] = useSavedSetting("sidebar.needsYouFirst");
  const [grouping] = useSavedSetting("sidebar.grouping");
  const needsYouListed = needsYouFirst || grouping === "state";
  const desktop = desktopWindow !== undefined;
  const root = useRef<HTMLDivElement>(null);
  const history = useHistory();
  const view = seenView(history);
  const workspace = workingView(history);
  const context = useShownSession(workspace);
  const shown = view.kind === "settings" ? null : context;
  const scope = useSource();
  const { machines, loaded } = useMachines();
  const { instance, localServer, update } = useDesktop();
  useLayoutEffect(() => observe(update), [update]);
  const client = localServer === false && machines.length === 0;
  const toolsFit = toolsPaneFits(view);
  const tools = state.tools && toolsFit;
  const mission = workspace.kind === "mission" ? workspace : null;
  const project = useHasMission(mission?.id ?? null) && mission ? projectKey(mission) : null;
  const projectPane = useProjectPane(project, view.kind === "mission");
  const inProject = projectPane !== null && view.kind === "mission";
  const narrow = projectOverlay(window);
  const covers = inProject && projectPane.covers;
  const projectShown = inProject && (narrow ? covers : projectPane.open);
  const place = inProject ? project! : "";
  const projectMoves = usePanelTransition(projectShown, place);
  const side = inProject ? projectSide : toolsSide;
  const sizes = paneSizes(state, window, tools || projectShown, side);
  const projectSize = projectPaneSize(state, window, projectPane?.share ?? 0);
  const sidebar = sidebarShown(state, window, tools || projectShown, side);
  const small = sidebarOverlay(window, side);
  const sidebarOver = sidebar && small;
  const beside = sidebar && !sidebarOver;
  const paddingMoves = usePanelTransition(beside, place);
  useFocusRescue(root, { ...state, sidebar, tools, project: projectShown }, sidebarOver);
  const toolsWide = useToolsWide() && tools;
  const toolsOver = tools && !toolsWide && toolsOverlay(window);
  const pageVisible =
    !useFullScreenDialogOpen() && !sidebarOver && currentView(history).kind !== "start";
  const conversationVisible = pageVisible && !toolsWide && !toolsOver && !covers;
  const sessionKey = shown ? `${shown.session.machine}:${shown.session.id}` : null;
  useEffect(() => {
    if (!state.tools) setToolsWide(false);
  }, [state.tools]);
  useEffect(() => {
    if (!toolsWide) return;
    const leave = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented && !overlayOpen()) setToolsWide(false);
    };
    document.addEventListener("keydown", leave);
    return () => document.removeEventListener("keydown", leave);
  }, [toolsWide]);
  const toolsOpened = useRef(tools);
  useLayoutEffect(() => {
    const opened = tools && !toolsOpened.current;
    toolsOpened.current = tools;
    if ((opened && takeQuietOpening()) || !toolsOver) return;
    const pane = root.current?.querySelector<HTMLElement>('aside[data-region="tools"]');
    if (!pane || (!opened && pane.contains(document.activeElement))) return;
    const focusTab = () =>
      pane
        .querySelector<HTMLElement>('[role="tab"][aria-selected="true"], [data-tab-list] button')
        ?.focus();
    focusTab();
    if (pane.contains(document.activeElement)) return;
    pane.addEventListener("transitionend", focusTab, { once: true });
    return () => pane.removeEventListener("transitionend", focusTab);
  }, [tools, toolsOver]);
  const inPlaceOfChat = covers && narrow;
  useLayoutEffect(() => {
    const pane = root.current?.querySelector('[data-region="project"]');
    if (!inPlaceOfChat || !pane || wantedThreadFocus() || pane.contains(document.activeElement))
      return;
    const arrow = pane.querySelector<HTMLElement>("[data-thread-arrow]");
    const tab = pane.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]');
    (arrow?.closest('[role="tabpanel"]')?.matches("[hidden]") ? tab : (arrow ?? tab))?.focus();
  }, [inPlaceOfChat]);
  useLeaveOnEscape(covers && !narrow, uncoverChat);
  useLeaveOnEscape(toolsOver, closeOverTools);
  useLeaveOnEscape(sidebarOver, closeSidebarOver);
  useEffect(closeSidebarOver, [view]);
  const focusComposerOnReturn = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (view.kind !== "session") return;
    return subscribeHistory(() => {
      if (
        currentView(getHistory()).kind === "settings" &&
        composerOf(view.id) === document.activeElement
      )
        focusComposerOnReturn.current = view.id;
    });
  }, [view]);
  useLayoutEffect(() => {
    if (view.kind === "settings") return;
    if (view.kind === "session" && focusComposerOnReturn.current === view.id)
      focusComposer(view.id);
    focusComposerOnReturn.current = null;
  }, [view]);
  useFocusAfterSettings(view);
  useEffect(() => {
    const width = sessionKey ? arrangementFor(sessionKey).width : undefined;
    if (width !== undefined && width !== getLayout().state.toolsWidth)
      setToolsWidth(width, { persist: false });
  }, [sessionKey]);
  function resizeTools(width: number, done: boolean) {
    setToolsWidth(width, { persist: done });
    if (done && sessionKey) setToolsWidthFor(sessionKey, width);
  }
  const header = useHeaderPlaces(ViewMenu);
  const shifted = window.width >= 1920 && header.layout === "shifted-session";
  const column =
    window.width >= 1920 &&
    (header.layout === "empty-automations" ? "basis-280 px-2.5" : headerColumns[view.kind]);
  const clusterWith = (inMenu: boolean) => (
    <ControlCluster
      tools={tools}
      toolsFit={toolsFit}
      small={small}
      inMenu={inMenu}
      bottom={state.bottom}
      desktopWindow={desktopWindow}
      project={inProject && mission ? { view: mission, shown: projectShown, narrow } : null}
    />
  );
  const cluster = clusterWith(
    (!!shown || inProject) && !tools && !projectShown && panesInMenu(window),
  );
  const keptPage = client ? (
    loaded && <FirstConnection />
  ) : workspace.kind === "webhooks" || workspace.kind === "schedules" ? (
    <SchedulesView key={scope.routeKey ?? workspace.machine} view={workspace} />
  ) : workspace.kind === "missions" ? (
    <SourceProvider source={directory ?? scope}>
      <MissionsPage />
    </SourceProvider>
  ) : workspace.kind === "mission" ? (
    <MissionView
      key={projectKey(workspace)}
      view={workspace}
      chat={(session, inPlaceOfComposer) =>
        drawChat(session, conversationVisible, inPlaceOfComposer)
      }
    />
  ) : null;
  const layout = (
    <div
      ref={root}
      className="relative flex h-dvh w-full overflow-hidden bg-window text-ui text-primary"
    >
      <div className={sidebarOver ? "absolute inset-y-0 left-0 z-40 bg-window" : "contents"}>
        <Region
          as="aside"
          region="sidebar"
          label="Sidebar"
          shown={sidebar}
          axis="width"
          size={sizes.sidebarWidth}
          place={place}
          className="@container/sidebar sidebar-metrics"
        >
          <SourceProvider source={directory ?? scope}>
            <Sidebar desktop={desktop} shown={sidebar} />
          </SourceProvider>
        </Region>
      </div>
      {sidebarOver ? <Scrim onClose={closeSidebarOver} className="z-35" /> : null}
      {beside ? (
        <ResizeHandle
          label="Resize sidebar"
          orientation="vertical"
          edge="trailing"
          value={sizes.sidebarWidth}
          min={sizes.sidebar.min}
          max={sizes.sidebar.max}
          onResize={(width, done) =>
            setSidebarWidth(manualWidth(width, sidebarWidths.default, window.width), {
              persist: done,
            })
          }
          onReset={() => setSidebarWidth(sidebarWidths.default)}
        />
      ) : null}
      <div
        inert={sidebarOver}
        className={cx(
          "flex min-w-0 flex-1 flex-col py-2 pr-2",
          paddingMoves && "transition-[padding] duration-(--motion-panel) ease-out",
          !beside && "pl-2",
        )}
      >
        {!beside && (
          <SourceProvider source={directory ?? scope}>
            <div className="flex max-h-72 shrink-0 flex-col gap-2 overflow-y-auto not-empty:mb-2">
              <AllCloneNotices className="sheet bg-sheet" />
            </div>
          </SourceProvider>
        )}
        <AwayBar className="sheet mb-2 bg-sheet" drags={desktop} />
        <UnsavedNotice />
        <div className="relative flex min-h-0 flex-1">
          <main
            aria-label="Main"
            aria-hidden={covers || undefined}
            inert={toolsWide || toolsOver || covers}
            className={cx(
              "sheet bg-sheet flex min-w-0 flex-1 flex-col",
              toolsWide && "hidden",
              covers && "invisible absolute inset-0",
            )}
          >
            <TopBar
              desktop={desktop}
              className={cx("@container", shifted && "relative mr-74 gap-[8px]! px-0!")}
            >
              <div className={column ? "flex flex-1 items-center gap-1" : "contents"}>
                {beside ? null : (
                  <>
                    <HiddenSidebarToggle view={view} />
                    {!small && <HistoryButtons />}
                  </>
                )}
              </div>
              <div className={column ? cx("flex min-w-0 items-center gap-1", column) : "contents"}>
                <div
                  className={
                    instance?.kind === "other"
                      ? "flex min-w-0 flex-1 items-center gap-1"
                      : "contents"
                  }
                >
                  {client && view.kind !== "settings" ? null : shown ? (
                    <>
                      <PageTitle
                        title={<HeaderTitle session={shown.session} />}
                        belongsTo={
                          <span className="flex min-w-0 items-baseline gap-2.5">
                            {shown.session.webhook && (
                              <button
                                type="button"
                                className="rounded-row hover:text-primary"
                                onClick={() =>
                                  showView({
                                    kind: "webhooks",
                                    machine: shown.session.machine,
                                    id: shown.session.webhook!,
                                  })
                                }
                              >
                                Webhook
                              </button>
                            )}
                            {shown.owner?.kind === "automation" && (
                              <AutomationOf
                                machine={shown.owner.session.machine}
                                id={shown.owner.id}
                              />
                            )}
                            {shown.owner?.kind === "mission" && (
                              <MissionOf
                                machine={shown.owner.session.machine}
                                id={shown.owner.id}
                                thread={threadOf(scope, shown.session)?.thread}
                              />
                            )}
                            <button
                              type="button"
                              className="max-w-full truncate rounded-row hover:text-primary"
                              onClick={() => showProject(shown.session.project)}
                            >
                              {shown.project}
                            </button>
                          </span>
                        }
                      />
                    </>
                  ) : view.kind === "project" ? null : (
                    <PageTitle title={viewTitle(view)} />
                  )}
                  <div ref={header.setBelongsTo} className="flex min-w-0 empty:hidden" />
                </div>
                {instance?.kind === "other" ? (
                  <span className="flex max-w-[30%] min-w-0">
                    <Badge variant="accent">
                      <span role="note" aria-label={`Instance ${instance.label}`}>
                        {instance.label}
                      </span>
                    </Badge>
                  </span>
                ) : null}
                <div
                  className={cx(
                    "flex items-center justify-end gap-1",
                    instance?.kind === "other" ? "shrink-0" : "flex-1",
                  )}
                >
                  <div ref={header.setButtons} className="flex items-center gap-1 empty:hidden" />
                  {(!beside || !needsYouListed) && (
                    <NextRequest
                      compact
                      onEmpty={() =>
                        root.current
                          ?.querySelector<HTMLElement>('main [data-toggle="sidebar"]')
                          ?.focus()
                      }
                    />
                  )}
                </div>
              </div>
              <div className={column ? "flex flex-1 justify-end" : "contents"}>
                {!tools &&
                  !projectShown &&
                  (shifted ? (
                    <div className="absolute -right-74 pr-(--bar-inset)">{cluster}</div>
                  ) : (
                    cluster
                  ))}
              </div>
            </TopBar>
            <header.Provider value={header.places}>
              {settings}
              {keptPage !== null ? (
                <Activity mode={view.kind === "settings" ? "hidden" : "visible"}>
                  {keptPage}
                </Activity>
              ) : view.kind === "settings" ? null : view.kind === "usage" ? (
                <SourceProvider source={directory ?? scope}>
                  <UsageWorkspace />
                </SourceProvider>
              ) : view.kind === "project" ? (
                <SourceProvider source={directory ?? scope}>
                  <ProjectPage
                    view={view}
                    sessions={(entry) => <ProjectSessions entry={entry} />}
                  />
                </SourceProvider>
              ) : view.kind === "coming-soon" ? (
                <Bots />
              ) : view.kind === "forge" && forge ? (
                <Forge view={view} navigation={forge} directory={directory} />
              ) : shown ? (
                <SessionView session={shown.session} visible={conversationVisible} />
              ) : (
                <NewSessionView
                  key={scope.routeKey}
                  automation={view.kind === "new" && view.automation}
                />
              )}
            </header.Provider>
          </main>
          {toolsOver ? <Scrim onClose={closeOverTools} className="z-20 rounded-sheet" /> : null}
          <div
            className={cx(
              "flex min-w-0 shrink-0",
              toolsWide && "flex-1",
              toolsOver && "absolute inset-y-0 right-0 z-30",
            )}
          >
            {tools && !toolsWide ? (
              <ResizeHandle
                label="Resize tools pane"
                orientation="vertical"
                value={sizes.toolsWidth}
                min={sizes.tools.min}
                max={sizes.tools.max}
                onResize={resizeTools}
                onReset={() => resizeTools(toolsWidths.default, true)}
              />
            ) : null}
            <Region
              as="aside"
              region="tools"
              label="Tools"
              shown={tools}
              axis="width"
              size={sizes.toolsWidth}
              place={place}
              fill={toolsWide}
              sheet
            >
              <Activity mode={view.kind === "settings" ? "hidden" : "visible"}>
                <ToolsPane
                  session={context?.session ?? null}
                  shown={state.tools && toolsPaneFits(workspace)}
                  desktop={desktop}
                  controls={tools ? cluster : null}
                />
              </Activity>
            </Region>
          </div>
          {project !== null && projectPane && mission && (
            <div className={cx("flex min-w-0 shrink-0", covers && "flex-1")}>
              {projectShown && !covers ? (
                <ResizeHandle
                  label="Resize project pane"
                  orientation="vertical"
                  value={projectSize.width}
                  min={projectSize.min}
                  max={projectSize.max}
                  onResize={(width, done) => changeProjectPaneShare(width / projectSize.room, done)}
                  onReset={() => changeProjectPaneShare(0.5)}
                />
              ) : null}
              <Region
                as="aside"
                region="project"
                label="Project pane"
                shown={projectShown}
                axis="width"
                size={projectSize.width}
                place={place}
                fill={covers}
                sheet
              >
                <Activity mode={projectShown || projectMoves ? "visible" : "hidden"}>
                  <ProjectPane
                    key={project}
                    view={mission}
                    project={project}
                    tab={projectPane.tab}
                    added={projectPane.added}
                    covers={covers}
                    hasRoom={!narrow}
                    desktop={desktop}
                    visible={projectShown && pageVisible}
                    conversation={drawThread}
                    start={covers && !beside ? <HiddenSidebarToggle view={view} /> : null}
                    controls={projectShown || projectMoves ? clusterWith : null}
                  />
                </Activity>
              </Region>
            </div>
          )}
        </div>
        {state.bottom ? (
          <ResizeHandle
            label="Resize bottom pane"
            orientation="horizontal"
            value={sizes.bottomHeight}
            min={sizes.bottom.min}
            max={sizes.bottom.max}
            onResize={(height, done) => setBottomHeight(height, { persist: done })}
            onReset={() => setBottomHeight(bottomHeights.default)}
          />
        ) : null}
        <Region
          as="section"
          region="bottom"
          label="Bottom pane"
          shown={state.bottom}
          axis="height"
          size={sizes.bottomHeight}
          sheet
        >
          {state.bottom ? <AskingTerminals session={context?.session ?? null} /> : null}
        </Region>
      </div>
    </div>
  );
  return (
    <PageProvider desktop={pages} session={context?.session ?? null}>
      <HelpDialogs />
      <SourceProvider source={directory ?? scope}>
        <NewProject />
        <ProjectSettings />
      </SourceProvider>
      <GettingStarted gitFor={gitFor} />
      <WorktreeDialogs gitFor={gitFor} view={shown?.session.id}>
        <ProjectLinks source={directory ?? scope}>
          <MoveDialogs source={directory ?? scope}>
            <MovesIntoProjects source={directory ?? scope}>
              <TakeableConversations>{layout}</TakeableConversations>
              {project !== null && mission && (
                <FileBesideChat key={project} view={mission} chat={drawChat} thread={drawThread} />
              )}
            </MovesIntoProjects>
          </MoveDialogs>
        </ProjectLinks>
      </WorktreeDialogs>
    </PageProvider>
  );
}
