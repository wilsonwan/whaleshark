import { Browser, BrowserLabel } from "../browser/Browser";
import { ChangesView } from "../changes/ChangesView";
import { DetailsView } from "../details/DetailsView";
import { FilesView } from "../files/FilesView";
import { Maximize2, Minimize2, Plus, X } from "lucide-react";
import { plainText } from "../git/paths";
import { useVisuals } from "../pages/context";
import { VisualPanel } from "../pages/VisualPanel";
import { IconButton } from "../ui/IconButton";
import { Revealed } from "../ui/Revealed";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { GitView } from "../git/GitView";
import { PullRequestView } from "../git/PullRequestView";
import { gitStoreFor, retireGitStore, setGitCommandSource, useGitDirectory } from "../git/holder";
import { useGitSource } from "../git/source";
import { useSourceState } from "../sessions/data";
import { folderOwner, type Session } from "../sessions/model";
import { SubagentsView } from "../subagents/SubagentsView";
import { Tabs, type TabItem } from "../ui/Tabs";
import { KeyHint } from "../ui/KeyHint";
import { Menu, MenuItem } from "../ui/Menu";
import {
  arrangementFor,
  closeToolTab,
  isToolTab,
  moveToolTab,
  openToolTab,
  tabForKey,
  toolTabKeys,
  toolTabLabels,
  toolTabs,
  useArrangement,
  type ToolTab,
} from "./tool-tabs";
import {
  getToolsTab,
  getToolsTabShows,
  selectToolsTab,
  showToolsTab,
  subscribeToolsTab,
  useToolsTab,
  type ToolsTab,
} from "./tools-tab";
import { setToolsWide, useToolsWide } from "./tools-wide";
import { goneWorktree, goneWorktreeText, type GoneWorktree } from "../worktrees/gone";

interface ToolsTabEntry {
  value: ToolsTab;
  label: string;
  panel: (session: Session | null, branch?: string, gone?: GoneWorktree) => ReactNode;
}

function GoneWorktreeNotice({ state }: { state: GoneWorktree }) {
  return <div className="m-auto p-4 text-center text-muted">{goneWorktreeText[state]}</div>;
}

const toolsTabs: readonly ToolsTabEntry[] = [
  {
    value: "git",
    label: "Git",
    panel: (session, branch, gone) =>
      gone ? (
        <GoneWorktreeNotice state={gone} />
      ) : session ? (
        <GitView key={JSON.stringify([session.id, branch])} session={session} branch={branch} />
      ) : (
        <div className="flex min-h-0 flex-1 items-center justify-center p-4 text-center text-muted">
          Open a session to see its Git status
        </div>
      ),
  },
  {
    value: "changes",
    label: "Changes",
    panel: (session, branch, gone) =>
      gone ? (
        <GoneWorktreeNotice state={gone} />
      ) : session ? (
        <ChangesView key={JSON.stringify([session.id, branch])} session={session} branch={branch} />
      ) : (
        <div className="m-auto p-4 text-muted">Open a session to see its changes</div>
      ),
  },
  {
    value: "pull-request",
    label: "Pull request",
    panel: (session, branch, gone) =>
      gone ? (
        <GoneWorktreeNotice state={gone} />
      ) : session ? (
        <PullRequestView
          key={JSON.stringify([session.id, branch])}
          session={session}
          branch={branch}
        />
      ) : (
        <div className="m-auto p-4 text-muted">Open a session to see its pull request</div>
      ),
  },
  {
    value: "details",
    label: "Details",
    panel: (session, branch) =>
      session ? (
        <DetailsView key={JSON.stringify([session.id, branch])} session={session} branch={branch} />
      ) : (
        <div className="m-auto p-4 text-muted">Open a session to see its details</div>
      ),
  },
  {
    value: "files",
    label: "Files",
    panel: (session, branch, gone) =>
      gone ? (
        <GoneWorktreeNotice state={gone} />
      ) : session ? (
        <FilesView key={JSON.stringify([session.id, branch])} session={session} branch={branch} />
      ) : (
        <div className="m-auto p-4 text-muted">Open a session to see its files</div>
      ),
  },
  {
    value: "browser",
    label: "Browser",
    panel: (session) => <Browser key={session?.id} session={session} />,
  },
  {
    value: "subagents",
    label: "Subagents",
    panel: (session) =>
      session ? (
        <SubagentsView key={session.id} session={session} />
      ) : (
        <div className="m-auto p-4 text-muted">Open a session to see its subagents</div>
      ),
  },
];

const skip = () => () => {};
const noSnapshot = () => null;

function TabList({ tabs, open }: { tabs: readonly ToolTab[]; open: (tab: ToolTab) => void }) {
  return (
    <div
      role="group"
      aria-label="Open a tab"
      className="m-auto flex w-56 flex-col gap-1 p-4"
      onKeyDown={(event) => {
        const tab = tabForKey(event.key);
        if (!tab || !tabs.includes(tab) || event.ctrlKey || event.metaKey || event.altKey) return;
        event.preventDefault();
        open(tab);
      }}
    >
      <p className="pb-1 text-small text-muted">Open a tab</p>
      {tabs.map((tab) => (
        <button
          key={tab}
          type="button"
          onClick={() => open(tab)}
          className="flex h-8 items-center justify-between rounded-row px-2 text-left hover:bg-hover"
        >
          {toolTabLabels[tab]}
          <KeyHint>{toolTabKeys[tab]}</KeyHint>
        </button>
      ))}
    </div>
  );
}

function AddTab({ tabs, open }: { tabs: readonly ToolTab[]; open: (tab: ToolTab) => void }) {
  const [shown, setShown] = useState(false);
  const letters = useRef({ tabs, open });
  useLayoutEffect(() => {
    letters.current = { tabs, open };
  });
  useEffect(() => {
    if (!shown) return;
    const press = (event: KeyboardEvent) => {
      const chosen = tabForKey(event.key);
      if (!chosen || !letters.current.tabs.includes(chosen) || event.ctrlKey || event.metaKey)
        return;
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
      {tabs.map((tab) => (
        <MenuItem key={tab} hint={toolTabKeys[tab]} onClick={() => choose(tab)}>
          {toolTabLabels[tab]}
        </MenuItem>
      ))}
    </Menu>
  );
}

const noRepositoryReason = "No Git repository in this project";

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
  const branch = session ? folderOwner(session, directory?.sessions).worktree?.branch : undefined;
  const gone = session ? goneWorktree(session, directory?.sessions) : undefined;
  useGitDirectory(source, session, branch);
  const store = session ? gitStoreFor(source, session.id, branch) : null;
  const snapshot = useSyncExternalStore(
    store?.subscribe ?? skip,
    store?.getSnapshot ?? noSnapshot,
    noSnapshot,
  );
  const noRepository =
    snapshot?.status.kind === "shown" && snapshot.status.status.repository === null;
  const key = session ? `${session.machine}:${session.id}` : "";
  const { open: openTabs } = useArrangement(key);
  const closedTabs = toolTabs.filter((entry) => !openTabs.includes(entry));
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
  useEffect(() => {
    if (handledShows.current === shows) return;
    handledShows.current = shows;
    const asked = getToolsTab();
    if (isToolTab(asked) && !arrangementFor(key).open.includes(asked)) openToolTab(key, asked);
  }, [shows, key]);
  const values: ToolsTab[] = [...openTabs, ...beside.map((visual) => visual.value)];
  const selected = values.includes(tab) ? tab : values[0];
  const closeTab = (entry: ToolTab) => {
    if (entry === selected) {
      const index = values.indexOf(entry);
      const next = values[index + 1] ?? values[index - 1];
      if (next) selectToolsTab(next);
    }
    closeToolTab(key, entry);
  };
  const openTab = (entry: ToolTab) => {
    openToolTab(key, entry);
    showToolsTab(entry);
    requestAnimationFrame(() =>
      document
        .querySelector<HTMLElement>('[aria-label="Tool tabs"] [aria-selected="true"]')
        ?.focus(),
    );
  };
  const items: TabItem<ToolsTab>[] = openTabs.map((value) => {
    const entry = toolsTabs.find((candidate) => candidate.value === value)!;
    const disabled = noRepository && (value === "git" || value === "pull-request");
    return {
      value,
      label: value === "browser" ? <BrowserLabel session={session} /> : entry.label,
      disabled,
      title: disabled ? noRepositoryReason : undefined,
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
      after:
        selected === value ? (
          <IconButton
            label={"Close " + toolTabLabels[value]}
            icon={<X />}
            className="-ml-1 shrink-0 [--icon-button-size:calc(var(--spacing)*6)]"
            onClick={() => closeTab(value)}
          />
        ) : undefined,
      panel: shown && selected === value ? entry.panel(session, branch, gone) : null,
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
        after: (
          <IconButton
            label={"Close visual " + title}
            icon={<X />}
            onClick={() => visuals.bringBack(visual)}
          />
        ),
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
    <div className="@container flex min-h-0 flex-1 flex-col">
      <Tabs
        aria-label="Tool tabs"
        tabs={items}
        value={selected}
        onValueChange={showToolsTab}
        bar={{
          drags: desktop,
          className: barWithTabsOnTheirOwnLineWhenNarrow,
          beside: <AddTab tabs={closedTabs} open={openTab} />,
          end: <div className="flex shrink-0 items-center gap-1">{end}</div>,
        }}
        className={[
          "gap-1!",
          items.length ? "min-h-0 flex-1" : "",
          "[&>[role=tabpanel]]:flex [&>[role=tabpanel]]:min-h-0 [&>[role=tabpanel]]:flex-1 [&>[role=tabpanel]]:flex-col",
        ].join(" ")}
      />
      {items.length === 0 ? <TabList tabs={closedTabs} open={openTab} /> : null}
    </div>
  );
}
