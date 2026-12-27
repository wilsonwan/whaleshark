import { Button } from "@base-ui/react/button";
import { Browser, useBrowserTab } from "../browser/Browser";
import { ChangesView } from "../changes";
import { DeviceTab, useShowsDevices, useSessionDesktop, chooseDesktopHere } from "../devices";
import { FilesView } from "../files";
import { SelectionArea } from "../composer";
import { FilePicture } from "../pictures";
import { Maximize2, Minimize2, Plus } from "lucide-react";
import { plainText } from "../git/paths";
import { useVisuals } from "../pages/context";
import { VisualPanel } from "../pages/VisualPanel";
import { cx, disabledLook, inlineIcon } from "../ui/classes";
import { IconButton } from "../ui/IconButton";
import { Revealed } from "../ui/Revealed";
import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from "react";
import { GitView } from "../git/GitView";
import { PullRequestView } from "../git/PullRequestView";
import { gitStoreFor, retireGitStore, setGitCommandSource, useGitDirectory } from "../git/holder";
import { useGitSource } from "../git/source";
import { useCapabilities } from "../new-session";
import { useSource, useSourceState, isWithoutFolder, folderOwner, type Session } from "../sessions";
import { canHaveSideChat, openSideChat } from "../side-chat";
import { SideChatView } from "../side-chat-panel";
import { SubagentsView } from "../subagents";
import { Tabs, type TabItem } from "../ui/Tabs";
import { KeyHint } from "../ui/KeyHint";
import { Menu, MenuItem } from "../ui/Menu";
import {
  closeToolTab,
  isToolTab,
  moveToolTab,
  openToolTab,
  tabForKey,
  toolTabIcons,
  toolTabKeys,
  toolTabLabels,
  toolTabs,
  useArrangement,
  type ToolTab,
} from "./tool-tabs";
import {
  getToolsTabShows,
  hideToolsPane,
  showToolsTab,
  subscribeToolsTab,
  useToolsTab,
  type ToolsTab,
} from "./tools-tab";
import { setToolsWide, useToolsWide } from "./tools-wide";
import { RelocateFolder } from "../projects";
import { goneWorktree, goneWorktreeText } from "../worktrees/gone";

interface ToolsTabEntry {
  value: ToolTab;
  panel: (
    session: Session | null,
    branch: string | undefined,
    gone: ReactNode,
    /** Closes the tab, and the pane when nothing else is in it. */
    leave: () => void,
  ) => ReactNode;
}

const toolsTabs: readonly ToolsTabEntry[] = [
  {
    value: "git",
    panel: (session, branch, gone) =>
      gone ??
      (session ? (
        <GitView
          key={JSON.stringify([session.id, branch])}
          session={session}
          branch={branch}
          RelocateFolder={RelocateFolder}
        />
      ) : (
        <div className="flex min-h-0 flex-1 items-center justify-center p-4 text-center text-muted">
          Open a session to see its Git status
        </div>
      )),
  },
  {
    value: "changes",
    panel: (session, branch, gone) =>
      gone ??
      (session ? (
        <ChangesView key={JSON.stringify([session.id, branch])} session={session} branch={branch} />
      ) : (
        <div className="m-auto p-4 text-muted">Open a session to see its changes</div>
      )),
  },
  {
    value: "pull-request",
    panel: (session, branch, gone) =>
      gone ??
      (session ? (
        <PullRequestView
          key={JSON.stringify([session.id, branch])}
          session={session}
          branch={branch}
        />
      ) : (
        <div className="m-auto p-4 text-muted">Open a session to see its pull request</div>
      )),
  },
  {
    value: "files",
    panel: (session, branch, gone) =>
      gone ??
      (session ? (
        <FilesView
          key={JSON.stringify([session.id, branch])}
          session={session}
          branch={branch}
          Picture={FilePicture}
          SelectionArea={SelectionArea}
          RelocateFolder={RelocateFolder}
        />
      ) : (
        <div className="m-auto p-4 text-muted">Open a session to see its files</div>
      )),
  },
  {
    value: "browser",
    panel: (session) => <Browser key={session?.id} session={session} />,
  },
  {
    value: "device",
    panel: (session, _branch, _gone, leave) => (
      <DeviceTab key={session?.id} session={session} leave={leave} />
    ),
  },
  {
    value: "subagents",
    panel: (session) =>
      session ? (
        <SubagentsView key={session.id} session={session} />
      ) : (
        <div className="m-auto p-4 text-muted">Open a session to see its subagents</div>
      ),
  },
  {
    value: "side-chat",
    panel: (session) => session && <SideChatView key={session.id} session={session} />,
  },
];

const skip = () => () => {};
const noSnapshot = () => null;

interface OpenableTab {
  tab: ToolTab;
  label: string;
  /** Why it cannot be opened now. */
  unavailable: string | undefined;
}

interface OpenableTabs {
  tabs: readonly OpenableTab[];
  open: (tab: ToolTab) => void;
}

function openedByKey(event: KeyboardEvent | ReactKeyboardEvent, tabs: readonly OpenableTab[]) {
  if (event.ctrlKey || event.metaKey || event.altKey) return undefined;
  const chosen = tabForKey(event.key);
  return tabs.find(({ tab, unavailable }) => tab === chosen && !unavailable)?.tab;
}

function TabIcon({ tab }: { tab: ToolTab }) {
  const Icon = toolTabIcons[tab];
  return <Icon aria-hidden />;
}

function TabList({ tabs, open }: OpenableTabs) {
  const heading = useId();
  return (
    <div
      role="group"
      aria-labelledby={heading}
      data-tab-list
      className="m-auto flex min-h-0 w-65 max-w-full flex-col gap-0.5 overflow-y-auto p-2"
    >
      <h2 id={heading} className="px-2 pb-2 text-ui font-semibold">
        Open beside the session
      </h2>
      {tabs.map(({ tab, unavailable, label }) => (
        <Button
          key={tab}
          disabled={!!unavailable}
          focusableWhenDisabled
          title={unavailable}
          onClick={() => open(tab)}
          className={cx(
            "flex min-h-8.5 items-center gap-2.5 rounded-row px-2 text-left text-ui transition-colors",
            "[&_svg]:text-muted not-data-disabled:hover:bg-hover",
            inlineIcon,
            disabledLook,
          )}
        >
          <TabIcon tab={tab} />
          <span className="min-w-0 flex-1 truncate">{label}</span>
          <KeyHint>{toolTabKeys[tab]}</KeyHint>
        </Button>
      ))}
    </div>
  );
}

function AddTab({ tabs, open }: OpenableTabs) {
  const [shown, setShown] = useState(false);
  const letters = useRef({ tabs, open });
  useLayoutEffect(() => {
    letters.current = { tabs, open };
  });
  useEffect(() => {
    if (!shown) return;
    const press = (event: KeyboardEvent) => {
      const chosen = openedByKey(event, letters.current.tabs);
      if (!chosen) return;
      event.preventDefault();
      event.stopPropagation();
      setShown(false);
      letters.current.open(chosen);
    };
    document.addEventListener("keydown", press, true);
    return () => document.removeEventListener("keydown", press, true);
  }, [shown]);
  if (tabs.length === 0) return null;
  const choose = (tab: ToolTab) => {
    setShown(false);
    open(tab);
  };
  return (
    <Menu
      open={shown}
      onOpenChange={setShown}
      finalFocus={() => false}
      trigger={<IconButton label="Open a tab" icon={<Plus />} className="shrink-0" />}
    >
      {tabs.map(({ tab, unavailable, label }) => (
        <MenuItem
          key={tab}
          icon={<TabIcon tab={tab} />}
          hint={toolTabKeys[tab]}
          disabled={!!unavailable}
          title={unavailable}
          onClick={() => choose(tab)}
        >
          {label}
        </MenuItem>
      ))}
    </Menu>
  );
}

const noRepositoryReason = "No Git repository in this folder";

const barWithTabsOnTheirOwnLineWhenNarrow =
  "min-h-(--bar-height) px-(--bar-inset) @max-[26rem]:flex-wrap-reverse @max-[26rem]:justify-end @max-[26rem]:gap-y-0 @max-[26rem]:py-2 @max-[26rem]:[&>:first-child]:basis-full";

export function ToolsPane({
  session,
  shown,
  desktop,
  controls,
}: {
  session: Session | null;
  shown: boolean;
  desktop: boolean;
  /** The window's own controls, at the end of the row of tabs. */
  controls: ReactNode;
}) {
  const source = useGitSource();
  const tab = useToolsTab();
  const shows = useSyncExternalStore(subscribeToolsTab, getToolsTabShows, getToolsTabShows);
  const visuals = useVisuals();
  const beside = visuals?.besides() ?? [];
  const directory = useSourceState();
  const [problem, report] = useState<{ session: string; message: string }>();
  const owner = session && folderOwner(session, directory?.sessions);
  const branch = owner?.worktree?.branch;
  const state = owner && goneWorktree(owner);
  const gone =
    owner && state ? (
      <div className="m-auto flex flex-col items-center gap-2 p-4 text-center text-muted">
        {goneWorktreeText[state]}
        {state === "missing" && (
          <RelocateFolder
            key={owner.project}
            project={owner.project}
            report={(message) => report({ session: owner.id, message })}
          />
        )}
      </div>
    ) : null;
  const withoutFolder = isWithoutFolder(directory, session?.project);
  useGitDirectory(source, withoutFolder ? null : session, branch);
  const store = session && !withoutFolder ? gitStoreFor(source, session.id, branch) : null;
  const snapshot = useSyncExternalStore(
    store?.subscribe ?? skip,
    store?.getSnapshot ?? noSnapshot,
    noSnapshot,
  );
  const noRepository =
    snapshot?.status.kind === "shown" && snapshot.status.status.repository === null;
  const key = session ? `${session.machine}:${session.id}` : "";
  const capabilities = useCapabilities(useSource(), session?.agent ?? "");
  const sideChats = session !== null && canHaveSideChat(session, capabilities);
  const devices = useShowsDevices();
  const desktopReady = useSessionDesktop(session);
  const labelFor = (tab: ToolTab) =>
    tab === "device" && desktopReady ? "Device · Linux desktop" : toolTabLabels[tab];
  const offered = (entry: ToolTab, isOpen: boolean) => {
    if (withoutFolder && (entry === "git" || entry === "pull-request" || entry === "changes"))
      return false;
    if (entry === "device") return devices ?? isOpen;
    return entry !== "side-chat" || sideChats;
  };
  const arrangement = useArrangement(key);
  const openTabs = arrangement.open.filter((entry) => offered(entry, true));
  const browser = useBrowserTab(openTabs.includes("browser") ? session : null);
  const lastSelected = openTabs.find((entry) => entry === arrangement.selected);
  const unavailable = (entry: ToolTab) =>
    noRepository && (entry === "git" || entry === "pull-request") ? noRepositoryReason : undefined;
  const closedTabs = toolTabs
    .filter((entry) => !openTabs.includes(entry) && offered(entry, false))
    .map((entry) => ({ tab: entry, label: labelFor(entry), unavailable: unavailable(entry) }));
  const wide = useToolsWide();
  const dragged = useRef<ToolTab | null>(null);
  const open = session !== null;
  useLayoutEffect(() => {
    setGitCommandSource(source);
    return () => setGitCommandSource(null);
  }, [source]);
  useEffect(() => {
    if (!open) retireGitStore();
  }, [open]);
  const handledShows = useRef(shows);
  useLayoutEffect(() => {
    if (handledShows.current === shows) return;
    handledShows.current = shows;
    if (isToolTab(tab)) openToolTab(key, tab);
  }, [shows, tab, key]);
  const values: ToolsTab[] = [...openTabs, ...beside.map((visual) => visual.value)];
  const visual = beside.find((entry) => entry.value === tab);
  const selected = visual?.value ?? lastSelected ?? values[0];
  const closeTab = (entry: ToolTab) => {
    if (entry === selected) {
      const index = values.indexOf(entry);
      const next = values[index + 1] ?? values[index - 1];
      if (next) showToolsTab(next);
    }
    if (entry === "browser") browser.close();
    closeToolTab(key, entry);
  };
  const leave = (entry: ToolTab) => {
    closeTab(entry);
    if (values.length === 1) hideToolsPane();
  };
  const selectTab = (entry: ToolsTab) => {
    if (entry === "device" && desktopReady && session) chooseDesktopHere(session);
    showToolsTab(entry);
  };
  const openTab = (entry: ToolTab) => {
    if (entry === "side-chat") return openSideChat();
    selectTab(entry);
    requestAnimationFrame(() =>
      document
        .querySelector<HTMLElement>('[aria-label="Tool tabs"] [aria-selected="true"]')
        ?.focus(),
    );
  };
  const items: TabItem<ToolsTab>[] = openTabs.map((value) => {
    const entry = toolsTabs.find((candidate) => candidate.value === value)!;
    const reason = unavailable(value);
    return {
      value,
      icon: <TabIcon tab={value} />,
      label: value === "browser" ? browser.label : labelFor(value),
      disabled: !!reason,
      title: reason,
      drag: {
        draggable: true,
        onDragStart: (event) => {
          dragged.current = value;
          event.dataTransfer.effectAllowed = "move";
        },
        onDragOver: (event) => {
          if (dragged.current && dragged.current !== value) event.preventDefault();
        },
        onDrop: (event) => {
          event.preventDefault();
          if (dragged.current) moveToolTab(key, dragged.current, value);
          dragged.current = null;
        },
        onDragEnd: () => {
          dragged.current = null;
        },
      },
      close: { label: "Close " + toolTabLabels[value], onClose: () => closeTab(value) },
      panel:
        shown && selected === value ? entry.panel(session, branch, gone, () => leave(value)) : null,
    };
  });
  if (visuals)
    for (const visual of beside) {
      const title = plainText(visual.title);
      items.push({
        value: visual.value,
        name: "Visual: " + title,
        label: (
          <>
            Visual: <Revealed text={visual.title} />
          </>
        ),
        close: { label: "Close visual " + title, onClose: () => visuals.bringBack(visual) },
        panel:
          shown && selected === visual.value ? (
            <VisualPanel key={visual.value} visuals={visuals} visual={visual} />
          ) : null,
      });
    }
  const end = (
    <>
      <IconButton
        label={wide ? "Show the conversation" : "Make wide"}
        icon={wide ? <Minimize2 /> : <Maximize2 />}
        className="shrink-0"
        shortcut={wide ? "Esc" : undefined}
        onClick={() => setToolsWide(!wide)}
      />
      {controls}
    </>
  );
  return (
    <div
      className="@container flex min-h-0 flex-1 flex-col"
      onKeyDown={(event) => {
        const chosen = items.length === 0 && openedByKey(event, closedTabs);
        if (!chosen || event.defaultPrevented) return;
        event.preventDefault();
        openTab(chosen);
      }}
    >
      <Tabs
        aria-label="Tool tabs"
        tabs={items}
        value={selected}
        onValueChange={selectTab}
        bar={{
          drags: desktop,
          className: barWithTabsOnTheirOwnLineWhenNarrow,
          beside: items.length > 0 && <AddTab tabs={closedTabs} open={openTab} />,
          end: <div className="flex shrink-0 items-center gap-1">{end}</div>,
        }}
        className={[
          "gap-1!",
          items.length ? "min-h-0 flex-1" : "",
          "[&>[role=tabpanel]]:flex [&>[role=tabpanel]]:min-h-0 [&>[role=tabpanel]]:flex-1 [&>[role=tabpanel]]:flex-col",
        ].join(" ")}
      />
      {problem && problem.session === owner?.id && (
        <p role="alert" className="text-small text-error wrap-anywhere">
          {plainText(problem.message)}
        </p>
      )}
      {items.length === 0 ? <TabList tabs={closedTabs} open={openTab} /> : null}
    </div>
  );
}
