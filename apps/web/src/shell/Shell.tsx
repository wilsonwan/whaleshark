import { Forge } from "../forge/Forge";
import { SchedulesView } from "../schedules/SchedulesView";
import { UpdateNotice } from "../update/Updates";
import { TerminalPane } from "../terminals/TerminalPane";
import { BranchMenu, WorktreeDialogs } from "../worktrees/SessionWorktree";
import { PageProvider } from "../pages/PageProvider";
import type { DesktopPages } from "../pages/desktop";
import { Button } from "@base-ui/react/button";
import {
  CalendarClock,
  ArrowLeft,
  ArrowRight,
  FolderPlus,
  Moon,
  PanelBottom,
  PanelLeft,
  PanelRight,
  Search,
  Settings,
  SquarePen,
  Sun,
} from "lucide-react";
import { useLayoutEffect, useRef, type ReactNode } from "react";
import { commandById, runCommand } from "../commands/registry";
import { ConnectionButton } from "../connection/ConnectionButton";
import { useDesktop } from "../connection/ServerSetup";
import { Badge } from "../ui/Badge";
import type { DesktopWindow } from "../desktop/desktop";
import { FirstConnection } from "../machines/ConnectionDialog";
import { useMachines } from "../machines/context";
import { MachinePicker } from "../machines/MachinePicker";
import { canGoBack, canGoForward, currentView, useHistory } from "../history/history";
import {
  bottomHeights,
  paneSizes,
  setBottomHeight,
  setToolsWidth,
  sidebarWidth,
  toolsWidths,
  useLayout,
} from "../layout/layout";
import { NewSessionView } from "../new-session/NewSessionView";
import {
  projectName,
  useSource,
  SourceProvider,
  type SessionSource,
  useSourceState,
} from "../sessions/data";
import { TitleText } from "../sessions/SessionRow";
import { SessionLists } from "../sessions/SessionLists";
import { switchShownScheme, useShowsDark } from "../theme/scheme";
import { cx } from "../ui/classes";
import { IconButton } from "../ui/IconButton";
import { KeyHint } from "../ui/KeyHint";
import { ResizeHandle } from "./ResizeHandle";
import { SessionView } from "./SessionView";
import { ToolsPane } from "./ToolsPane";
import { usePanelTransition } from "./usePanelTransition";
import { WindowControls } from "./WindowControls";

type Toggle = "sidebar" | "tools" | "bottom";

const toggleCommands: Record<Toggle, string> = {
  sidebar: "layout.sidebar",
  tools: "layout.tools",
  bottom: "layout.bottom",
};

/** The region whose toggle had focus when it was pressed. */
let pendingFocus: Toggle | null = null;

/** A pressable icon button that shows or hides a region through its command. */
function RegionToggle({
  region,
  label,
  icon,
  shown,
}: {
  region: Toggle;
  label: string;
  icon: ReactNode;
  shown: boolean;
}) {
  const command = commandById(toggleCommands[region]);
  return (
    <IconButton
      label={label}
      icon={icon}
      shortcut={command.shortcut}
      pressed={shown}
      onPressedChange={() => {
        // The pressed toggle can move to another top bar. Focus follows it there.
        const active = document.activeElement;
        if (active instanceof HTMLElement && active.dataset.toggle === region) {
          pendingFocus = region;
        }
        runCommand(command);
      }}
      data-toggle={region}
    />
  );
}

/** A top bar. In the desktop app its empty parts move the window. */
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
      className={cx("flex h-11 shrink-0 items-center gap-1 px-2", className)}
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
  children,
}: {
  as: "aside" | "section";
  region: Toggle;
  label: string;
  shown: boolean;
  axis: "width" | "height";
  size: number;
  className?: string;
  children: ReactNode;
}) {
  const animating = usePanelTransition(shown);
  const wide = axis === "width";
  return (
    <Tag
      data-region={region}
      aria-label={label}
      aria-hidden={shown ? undefined : true}
      inert={!shown}
      style={wide ? { width: shown ? size : 0 } : { height: shown ? size : 0 }}
      className={cx(
        "shrink-0 overflow-hidden",
        wide ? "h-full" : "w-full",
        !shown && "invisible",
        animating && "transition-[width,height,visibility] duration-(--motion-panel) ease-out",
      )}
    >
      <div
        style={wide ? { width: size } : { height: size }}
        className={cx("flex flex-col", wide ? "h-full" : "w-full", className)}
      >
        {children}
      </div>
    </Tag>
  );
}

function ControlCluster({
  tools,
  bottom,
  desktopWindow,
}: {
  tools: boolean;
  bottom: boolean;
  desktopWindow?: DesktopWindow;
}) {
  return (
    <div className="flex shrink-0 items-center gap-1">
      <RegionToggle region="bottom" label="Bottom pane" icon={<PanelBottom />} shown={bottom} />
      <RegionToggle region="tools" label="Tools pane" icon={<PanelRight />} shown={tools} />
      {desktopWindow ? (
        <>
          <div aria-hidden className="mx-1 h-5 w-px bg-line" />
          <WindowControls window={desktopWindow} />
        </>
      ) : null}
    </div>
  );
}

/** Go back and Go forward, each disabled when there is nowhere to go. */
function HistoryButtons() {
  // Subscribing re-renders the buttons when the history changes.
  useHistory();
  const back = commandById("history.back");
  const forward = commandById("history.forward");
  return (
    <div className="flex shrink-0 items-center gap-0.5">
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
  const { instance } = useDesktop();
  const palette = commandById("palette.open");
  const settings = commandById("settings.open");
  const addProject = commandById("project.add");
  const newSession = commandById("session.new");
  const dark = useShowsDark();
  const search = useRef<HTMLButtonElement>(null);
  return (
    <>
      <TopBar desktop={desktop}>
        <RegionToggle region="sidebar" label="Sidebar" icon={<PanelLeft />} shown={shown} />
        <span className="shrink-0 text-ui font-semibold tracking-[0.04em] uppercase">
          Whaleshark
        </span>
        {instance?.kind === "other" ? (
          <Badge variant="accent">
            <span role="note" aria-label={`Instance ${instance.label}`}>
              {instance.label}
            </span>
          </Badge>
        ) : null}
        <div className="min-w-0 flex-1" />
        <MachinePicker className="max-w-36" />
        <HistoryButtons />
      </TopBar>
      <div className="flex items-center gap-1.5 px-3 pb-2">
        <Button
          className="rounded-md px-2 py-1 text-small hover:bg-hover"
          onClick={() => runCommand(commandById("forge.open"))}
        >
          Forge
        </Button>
        <Button
          ref={search}
          aria-label="Search"
          onClick={() => runCommand(palette)}
          className={cx(
            "flex h-7 min-w-0 flex-1 items-center gap-2 rounded-md border border-line bg-elevated px-2",
            "text-left text-small text-subtle transition-colors hover:border-line-strong",
            "[&_svg]:size-3.5 [&_svg]:shrink-0 [&_svg]:stroke-[1.75]",
          )}
        >
          <Search />
          <span className="min-w-0 flex-1 truncate">Search</span>
          <KeyHint>{palette.shortcut}</KeyHint>
        </Button>
        <IconButton
          label="Add project"
          icon={<FolderPlus />}
          variant="bordered"
          onClick={() => runCommand(addProject)}
        />
        <IconButton
          label={newSession.title}
          icon={<SquarePen />}
          variant="bordered"
          shortcut={newSession.shortcut}
          onClick={() => runCommand(newSession)}
        />
      </div>
      <SessionLists fallbackFocus={() => search.current} />
      <UpdateNotice />
      <div className="flex h-11.5 shrink-0 items-center gap-1 border-t border-line px-2">
        <IconButton
          label="Settings"
          icon={<Settings />}
          shortcut={settings.shortcut}
          onClick={() => runCommand(settings)}
        />
        <IconButton
          label="Schedules"
          icon={<CalendarClock />}
          onClick={() => runCommand(commandById("schedules.open"))}
        />
        <ConnectionButton />
        <IconButton
          label={dark ? "Switch to light mode" : "Switch to dark mode"}
          icon={dark ? <Sun /> : <Moon />}
          onClick={() => switchShownScheme(dark)}
        />
      </div>
    </>
  );
}

/** The view the centre area shows: a session that exists, or else the New session view. */
function useShownSession() {
  const history = useHistory();
  const state = useSourceState();
  const view = currentView(history);
  if (view.kind !== "session") return null;
  const session = state?.sessions.find((candidate) => candidate.id === view.id);
  return session ? { session, project: projectName(state, session.project) } : null;
}

function SessionTitle({ project, title }: { project: string; title: string }) {
  return (
    <div className="flex min-w-0 items-center gap-1.5 px-1.5">
      <span className="max-w-[40%] shrink-0 truncate text-muted">{project}</span>
      <span aria-hidden className="text-subtle">
        /
      </span>
      <span className="min-w-0 truncate font-semibold">
        <TitleText title={title} />
      </span>
    </div>
  );
}

/**
  Keeps focus on screen when the layout changes: on a toggle that moved to another top bar,
  and out of a region that was just hidden, onto the visible toggle for that region.
*/
function useFocusRescue(
  root: React.RefObject<HTMLDivElement | null>,
  state: Record<Toggle, boolean>,
) {
  const { sidebar, tools, bottom } = state;
  useLayoutEffect(() => {
    const pending = pendingFocus;
    pendingFocus = null;
    const active = document.activeElement;
    const hidden = active?.closest("[inert][data-region]");
    const region = hidden ? (hidden.getAttribute("data-region") as Toggle) : pending;
    if (!root.current || !region) return;
    const toggle = [
      ...root.current.querySelectorAll<HTMLElement>(`[data-toggle="${region}"]`),
    ].find((element) => !element.closest("[inert]"));
    if (toggle && toggle !== active) toggle.focus();
  }, [root, sidebar, tools, bottom]);
}

export function Shell({
  forge,
  gitFor,
  directory,
  desktopWindow,
  pages,
}: {
  forge?: import("../forge/navigation").ForgeNavigation;
  gitFor?: (machine: string) => import("../git/source").GitSource;
  directory?: SessionSource;
  desktopWindow?: DesktopWindow;
  pages?: DesktopPages;
}) {
  const { state, window } = useLayout();
  const sizes = paneSizes(state, window);
  const desktop = desktopWindow !== undefined;
  const root = useRef<HTMLDivElement>(null);
  const shown = useShownSession();
  const view = currentView(useHistory());
  const scope = useSource();
  const { machines, loaded } = useMachines();
  const client = useDesktop().localServer === false && machines.length === 0;
  useFocusRescue(root, state);
  const cluster = (
    <ControlCluster tools={state.tools} bottom={state.bottom} desktopWindow={desktopWindow} />
  );
  const layout = (
    <div ref={root} className="flex h-dvh w-full overflow-hidden bg-canvas text-ui text-primary">
      <Region
        as="aside"
        region="sidebar"
        label="Sidebar"
        shown={state.sidebar}
        axis="width"
        size={sidebarWidth}
        className="border-r border-line bg-surface"
      >
        <SourceProvider source={directory ?? scope}>
          <Sidebar desktop={desktop} shown={state.sidebar} />
        </SourceProvider>
      </Region>
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex min-h-0 flex-1">
          <main aria-label="Main" className="flex min-w-0 flex-1 flex-col bg-canvas">
            <TopBar desktop={desktop}>
              {state.sidebar ? null : (
                <>
                  <RegionToggle
                    region="sidebar"
                    label="Sidebar"
                    icon={<PanelLeft />}
                    shown={false}
                  />
                  <HistoryButtons />
                </>
              )}
              {client ? null : shown ? (
                <>
                  <SessionTitle project={shown.project} title={shown.session.title} />
                  <BranchMenu session={shown.session} />
                </>
              ) : (
                <span className="min-w-0 truncate px-1.5 font-semibold">
                  {view.kind === "forge"
                    ? "Forge"
                    : view.kind === "schedules"
                      ? "Schedules"
                      : "New session"}
                </span>
              )}
              <div className="flex-1" />
              {state.tools ? null : cluster}
            </TopBar>
            {client ? (
              loaded ? (
                <FirstConnection />
              ) : null
            ) : view.kind === "forge" && forge ? (
              <Forge view={view} navigation={forge} />
            ) : view.kind === "schedules" ? (
              <SchedulesView
                key={scope.routeKey ?? view.machine}
                machine={view.machine}
                linked={view.id}
              />
            ) : shown ? (
              <SessionView session={shown.session} />
            ) : (
              <NewSessionView key={scope.routeKey} />
            )}
          </main>
          {state.tools ? (
            <ResizeHandle
              label="Resize tools pane"
              orientation="vertical"
              value={sizes.toolsWidth}
              min={sizes.tools.min}
              max={sizes.tools.max}
              onResize={(width, done) => setToolsWidth(width, { persist: done })}
              onReset={() => setToolsWidth(toolsWidths.default)}
            />
          ) : null}
          <Region
            as="aside"
            region="tools"
            label="Tools"
            shown={state.tools}
            axis="width"
            size={sizes.toolsWidth}
            className="border-l border-line"
          >
            <TopBar desktop={desktop} className="bg-surface">
              <div className="flex-1" />
              {state.tools ? cluster : null}
            </TopBar>
            <ToolsPane session={shown?.session ?? null} shown={state.tools} />
          </Region>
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
          className="border-t border-line"
        >
          {state.bottom ? <TerminalPane session={shown?.session ?? null} /> : null}
        </Region>
      </div>
    </div>
  );
  return (
    <PageProvider desktop={pages} session={shown?.session ?? null}>
      <WorktreeDialogs gitFor={gitFor} view={shown?.session.id}>
        {layout}
      </WorktreeDialogs>
    </PageProvider>
  );
}
