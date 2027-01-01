import { Button } from "@base-ui/react/button";
import { Browser, useBrowserTab } from "../browser/Browser";
import { ChangesView, useFileReview } from "../changes";
import { DeviceTab, useShowsDevices, useSessionDesktop, chooseDesktopHere } from "../devices";
import { FilesView } from "../files";
import { SelectionArea, sideChatDraft } from "../composer";
import { FilePicture } from "../pictures";
import { Maximize2, Minimize2, Plus, SquareTerminal } from "lucide-react";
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
import {
  boundChat,
  canHaveSideChat,
  openSideChat,
  sideChatField,
  listTab,
  newChatTab,
  resumeChat,
  showChatTab,
  useChatList,
} from "../side-chat";
import { SideChatView, SideChatList } from "../side-chat-panel";
import { SubagentsView } from "../subagents";
import { Tabs, type TabItem } from "../ui/Tabs";
import { KeyHint } from "../ui/KeyHint";
import { Menu, MenuItem } from "../ui/Menu";
import {
  closeToolTab,
  isToolTab,
  moveToolTab,
  openToolTab,
  reopenToolTab,
  toolTabIcons,
  toolTabKeys,
  toolTabLabels,
  toolTabs,
  useArrangement,
  type ToolTab,
  type OpenTab,
} from "./tool-tabs";
import {
  getToolsTabShows,
  hideToolsPane,
  showToolsTab,
  subscribeToolsTab,
  useToolsTab,
  type ToolsTab,
} from "./tools-tab";
import { setToolsWide, updateLayout, useToolsWide, withTools } from "../layout";
import { settleFocus } from "../commands";
import { openTerminals, terminalFocus } from "../terminals";
import { opensTabMenu, TabMenu, type TabMenuPlace } from "./TabMenu";
import { chosenTab, useReopener } from "./reopen-tab";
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

function FilesPanel({ session, branch }: { session: Session; branch?: string }) {
  const review = useFileReview(session.id);
  return (
    <FilesView
      session={session}
      branch={branch}
      review={review}
      Picture={FilePicture}
      SelectionArea={SelectionArea}
      RelocateFolder={RelocateFolder}
    />
  );
}

const toolsTabs: readonly ToolsTabEntry[] = [
  {
    value: "git",
    panel: (session, branch, gone) =>
      gone ??
      (session ? (
        <GitView
          key={JSON.stringify([session.id, session.project, branch])}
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
        <ChangesView
          key={JSON.stringify([session.id, session.project, branch])}
          session={session}
          branch={branch}
        />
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
          key={JSON.stringify([session.id, session.project, branch])}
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
        <FilesPanel
          key={JSON.stringify([session.id, session.project, branch])}
          session={session}
          branch={branch}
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

const isChat = (tab: OpenTab): tab is "side-chat" | `side-chat:${string}` =>
  tab === "side-chat" || tab.startsWith("side-chat:");

const skip = () => () => {};
const noSnapshot = () => null;

/** What the list of tabs also offers. It opens the pane at the bottom and is no tab. */
const terminal = "terminal";
type Openable = ToolTab | typeof terminal | "new-chat";

const openableKeys: Record<Openable, string> = { ...toolTabKeys, terminal: "T", "new-chat": "N" };
const openableIcons = { ...toolTabIcons, terminal: SquareTerminal, "new-chat": Plus };

interface OpenableTab {
  tab: Openable;
  label: string;
  /** Why it cannot be opened now. */
  unavailable: string | undefined;
}

interface OpenableTabs {
  tabs: readonly OpenableTab[];
  open: (tab: Openable) => void;
}

function openedByKey(event: KeyboardEvent | ReactKeyboardEvent, tabs: readonly OpenableTab[]) {
  if (event.ctrlKey || event.metaKey || event.altKey) return undefined;
  const key = event.key.toUpperCase();
  return tabs.find(({ tab, unavailable }) => openableKeys[tab] === key && !unavailable)?.tab;
}

function TabIcon({ tab }: { tab: Openable }) {
  const Icon = openableIcons[tab];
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
          <KeyHint>{openableKeys[tab]}</KeyHint>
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
  const choose = (tab: Openable) => {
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
          hint={openableKeys[tab]}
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

const showPane = () => updateLayout((state) => withTools(state, true));

const focusChosenTab = () => requestAnimationFrame(() => chosenTab()?.focus());

function showTerminal() {
  openTerminals();
  settleFocus({ focusAfter: terminalFocus });
}

/** In milliseconds. */
const nothingClosedFor = 4000;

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
  const store =
    session && !withoutFolder ? gitStoreFor(source, session.id, session.project, branch) : null;
  const snapshot = useSyncExternalStore(
    store?.subscribe ?? skip,
    store?.getSnapshot ?? noSnapshot,
    noSnapshot,
  );
  const noRepository =
    snapshot?.status.kind === "shown" && snapshot.status.status.repository === null;
  const key = session ? `${session.machine}:${session.id}` : "";
  const sessions = useSource();
  const capabilities = useCapabilities(sessions, session?.agent ?? "");
  const sideChats = session !== null && canHaveSideChat(session, capabilities);
  const list = useChatList(sideChats ? session?.id : undefined);
  const multiple = sideChats && list.supported;
  const devices = useShowsDevices();
  const desktopReady = useSessionDesktop(session);
  const kind = (tab: OpenTab): ToolTab => (isChat(tab) ? "side-chat" : tab);
  const labelFor = (tab: OpenTab) => {
    if (tab === listTab) return "Side chats";
    if (session && multiple && isChat(tab)) {
      const id = boundChat(session, tab);
      return list.chats?.find((row) => row.id === id)?.title ?? "Side chat";
    }
    return tab === "device" && desktopReady ? "Device · Linux desktop" : toolTabLabels[kind(tab)];
  };
  const offered = (entry: ToolTab, isOpen: boolean) => {
    if (withoutFolder && (entry === "git" || entry === "pull-request" || entry === "changes"))
      return false;
    if (entry === "device") return devices ?? isOpen;
    return entry !== "side-chat" || sideChats;
  };
  const arrangement = useArrangement(key);
  useEffect(() => {
    if (session?.archivedAt == null) return;
    for (const entry of arrangement.open) if (isChat(entry)) closeToolTab(key, entry);
  }, [key, session?.archivedAt, arrangement.open]);
  const openTabs = arrangement.open.filter(
    (entry) => offered(kind(entry), true) && (!entry.startsWith("side-chat:") || multiple),
  );
  const browser = useBrowserTab(openTabs.includes("browser") ? session : null);
  const lastSelected = openTabs.find((entry) => entry === arrangement.selected);
  const unavailable = (entry: ToolTab) =>
    noRepository && (entry === "git" || entry === "pull-request") ? noRepositoryReason : undefined;
  const closedTabs = toolTabs
    .filter(
      (entry) =>
        (!openTabs.includes(entry) || (multiple && entry === "side-chat")) && offered(entry, false),
    )
    .map((entry) => ({
      tab: entry,
      label: entry === "side-chat" ? "Side chat" : labelFor(entry),
      unavailable: unavailable(entry),
    }));
  const wide = useToolsWide();
  const dragged = useRef<OpenTab | null>(null);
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
    if (tab === "side-chat:resume" && multiple && !list.chats && !list.failure) return;
    handledShows.current = shows;
    if (tab === "side-chat:resume") {
      const previous =
        multiple &&
        session &&
        !boundChat(session, "side-chat") &&
        sideChatDraft(sessions, session).hasUnsent;
      openToolTab(
        key,
        multiple && session && !previous
          ? resumeChat(
              session,
              list.chats ?? [],
              (entry) => sideChatDraft(sessions, session, entry).hasUnsent,
            )
          : "side-chat",
      );
    } else if (isToolTab(tab)) openToolTab(key, tab);
  }, [shows, tab, key, multiple, session, sessions, list.chats, list.failure]);
  const values: ToolsTab[] = [...openTabs, ...beside.map((visual) => visual.value)];
  const visual = beside.find((entry) => entry.value === tab);
  const selected = visual?.value ?? lastSelected ?? values[0];
  const remove = (entry: ToolsTab) => {
    const visual = beside.find(({ value }) => value === entry);
    if (visual) return visuals?.bringBack(visual);
    if (!isToolTab(entry)) return;
    if (entry === "browser") browser.close();
    closeToolTab(key, entry);
  };
  const closeTab = (entry: OpenTab) => {
    if (entry === selected) {
      const index = values.indexOf(entry);
      const next = values[index + 1] ?? values[index - 1];
      if (next) showToolsTab(next);
    }
    remove(entry);
  };
  const [menu, setMenu] = useState<TabMenuPlace | null>(null);
  const closeFromMenu = {
    one: (entry: ToolsTab) => {
      if (isToolTab(entry)) closeTab(entry);
      else remove(entry);
      focusChosenTab();
    },
    several: (entries: readonly ToolsTab[], next?: ToolsTab) => {
      if (next && selected && entries.includes(selected)) showToolsTab(next);
      for (const entry of entries) remove(entry);
      showPane();
      focusChosenTab();
    },
  };
  const leave = (entry: OpenTab) => {
    closeTab(entry);
    if (values.length === 1) hideToolsPane();
  };
  const selectTab = (entry: ToolsTab) => {
    if (entry === "device" && desktopReady && session) chooseDesktopHere(session);
    showToolsTab(entry);
  };
  const openTab = (entry: Openable) => {
    if (entry === "new-chat") return showChatTab(newChatTab());
    if (entry === terminal) return showTerminal();
    if (entry === "side-chat") return openSideChat();
    selectTab(entry);
    focusChosenTab();
  };
  const openable: OpenableTab[] = [...closedTabs];
  if (multiple) openable.push({ tab: "new-chat", label: "New side chat", unavailable: undefined });
  if (session) openable.push({ tab: terminal, label: "Terminal", unavailable: undefined });
  const [nothingClosed, setNothingClosed] = useState<{ key: string; shows: number }>();
  useEffect(() => {
    if (!nothingClosed) return;
    const timer = setTimeout(() => setNothingClosed(undefined), nothingClosedFor);
    return () => clearTimeout(timer);
  }, [nothingClosed]);
  useReopener(() => {
    const last = arrangement.closed?.findLast(
      ({ tab }) =>
        (multiple && isChat(tab)) ||
        closedTabs.some((entry) => entry.tab === tab && !entry.unavailable),
    );
    if (!last) {
      setNothingClosed({ key, shows });
      showPane();
      return null;
    }
    reopenToolTab(key, last.tab);
    if (isChat(last.tab)) showChatTab(last.tab);
    else openTab(last.tab);
    const target = isChat(last.tab) ? sideChatField : chosenTab;
    settleFocus({ focusAfter: target });
    return target;
  });
  const items: TabItem<ToolsTab>[] = openTabs.map((value) => {
    const entry = toolsTabs.find((candidate) => candidate.value === kind(value))!;
    const reason = unavailable(kind(value));
    const waitingForChat =
      multiple &&
      value === "side-chat" &&
      !arrangement.side?.ids[value] &&
      !list.chats &&
      !list.failure;
    return {
      value,
      icon: <TabIcon tab={kind(value)} />,
      label: value === "browser" ? browser.label : labelFor(value),
      disabled: !!reason,
      title: reason ?? (isChat(value) ? labelFor(value) : undefined),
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
      menu: opensTabMenu(value, setMenu),
      close: { label: "Close " + labelFor(value), onClose: () => closeTab(value) },
      panel:
        !shown || selected !== value || waitingForChat ? null : multiple &&
          session &&
          isChat(value) ? (
          value === listTab ? (
            <SideChatList key={key} session={session} />
          ) : (
            <SideChatView
              key={key + value}
              session={session}
              tab={value}
              title={labelFor(value)}
              newest={list.chats?.[0]?.id}
            />
          )
        ) : (
          entry.panel(session, branch, gone, () => leave(value))
        ),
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
        menu: opensTabMenu(visual.value, setMenu),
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
        const chosen = items.length === 0 && openedByKey(event, openable);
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
          beside: items.length > 0 && <AddTab tabs={openable} open={openTab} />,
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
      {nothingClosed?.key === key && nothingClosed.shows === shows && (
        <p role="status" className="px-4 py-2 text-center text-small text-muted">
          No closed tab to bring back
        </p>
      )}
      {items.length === 0 ? <TabList tabs={openable} open={openTab} /> : null}
      <TabMenu
        place={menu}
        tabs={values}
        onLeave={() => setMenu((now) => now && { ...now, isOpen: false })}
        close={closeFromMenu}
      />
    </div>
  );
}
