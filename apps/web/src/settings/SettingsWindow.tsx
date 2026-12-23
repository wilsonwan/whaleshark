import {
  ArrowLeft,
  AudioWaveform,
  Bell,
  BookA,
  BotMessageSquare,
  Folder,
  GitBranch,
  Info,
  Keyboard,
  MessagesSquare,
  Mic,
  Plug,
  Search,
  Server,
  SlidersHorizontal,
  Volume2,
  Wrench,
  type LucideIcon,
} from "lucide-react";
import { AwayBar } from "../composer";
import { McpPage } from "../mcp/McpPage";
import { useSource } from "../sessions";
import { Button } from "@base-ui/react/button";
import { useCallback, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { findSettings, openSetting, type SettingsItem } from "./search";
import { revealSetting, settingControl } from "./reveal";
import {
  closeSettings,
  focusAfterClose,
  getOverlays,
  openSettings,
  showSettingsPage,
  useOverlays,
  type SettingsPage,
} from "../shell/overlays";
import { AgentTools } from "./AgentTools";
import { AgentsPage, leaveAgent } from "../agents";
import { cx } from "../ui/classes";
import { DialogCloseButton, DialogFrame, DialogTitle } from "../ui/Dialog";
import { IconButton } from "../ui/IconButton";
import { ConnectionsPage } from "./ConnectionsPage";
import { DictationPage } from "./DictationPage";
import { WordListPage } from "./WordListPage";
import { ReadAloudPage } from "./ReadAloudPage";
import { ConversationPage } from "./ConversationPage";
import { AboutPage } from "./AboutPage";
import { HelpDialogs } from "../help/HelpMenu";
import { LicencesPage, OwnLicencePage } from "../licences";
import { GeneralPage } from "./GeneralPage";
import { WorktreesPage } from "./MachineWorktrees";
import { NotificationsPage } from "./NotificationsPage";
import { addProjectButtonMark, ProjectsPage } from "./ProjectsPage";
import { LeftOut, MachineScope } from "./MachineCaption";
import { SessionsPage } from "./SessionsPage";
import { ShortcutsPage } from "./ShortcutsPage";

interface PageEntry {
  id: SettingsPage;
  icon: LucideIcon;
  title: string;
  /** Whose settings the page holds: every connection's, or those of one at a time. */
  machines?: "all" | "own";
  /** Receives the connection the person works on. */
  render: (inUse: string) => React.ReactNode;
}

interface Category {
  title: string;
  pages: readonly PageEntry[];
}

/**
 * The categories in order. A category with no pages is not shown, and one with no title shows
 * its pages without a heading, apart from the categories above it.
 */
export const settingsCategories: readonly Category[] = [
  {
    title: "App",
    pages: [
      { id: "general", icon: SlidersHorizontal, title: "General", render: () => <GeneralPage /> },
      {
        id: "notifications",
        icon: Bell,
        title: "Notifications",
        render: () => <NotificationsPage />,
      },
      {
        id: "shortcuts",
        icon: Keyboard,
        title: "Keyboard shortcuts",
        render: () => <ShortcutsPage />,
      },
    ],
  },
  {
    title: "Voice",
    pages: [
      { id: "dictation", icon: Mic, title: "Dictation", render: () => <DictationPage /> },
      {
        id: "word-list",
        icon: BookA,
        title: "Word list",
        machines: "own",
        render: () => <WordListPage />,
      },
      { id: "read-aloud", icon: Volume2, title: "Read aloud", render: () => <ReadAloudPage /> },
      {
        id: "conversation",
        icon: AudioWaveform,
        title: "Voice conversation",
        render: () => <ConversationPage />,
      },
    ],
  },
  {
    title: "Workspace",
    pages: [
      {
        id: "projects",
        icon: Folder,
        title: "Projects",
        machines: "all",
        render: () => <ProjectsPage />,
      },
      {
        id: "worktrees",
        icon: GitBranch,
        title: "Worktrees",
        machines: "all",
        render: () => <WorktreesPage />,
      },
      {
        id: "connections",
        icon: Server,
        title: "Connections",
        machines: "all",
        render: () => <ConnectionsPage />,
      },
    ],
  },
  {
    title: "Agents",
    pages: [
      {
        id: "agents",
        icon: BotMessageSquare,
        title: "Agents",
        render: (inUse) => <AgentsPage inUse={inUse} />,
      },
      {
        id: "sessions",
        icon: MessagesSquare,
        title: "Sessions",
        machines: "all",
        render: () => <SessionsPage />,
      },
      { id: "mcp", icon: Plug, title: "MCP servers", machines: "own", render: () => <McpPage /> },
      {
        id: "agent-tools",
        icon: Wrench,
        title: "Agent tools",
        machines: "all",
        render: () => <AgentTools />,
      },
    ],
  },
  {
    title: "",
    pages: [{ id: "about", icon: Info, title: "About", render: () => <AboutPage /> }],
  },
];

/** The least width that shows the list beside the page, in pixels. Below it they take turns. */
const listBesideFrom = 760;

const pageColumn = "mx-auto w-full max-w-[920px]";
const pages = settingsCategories.flatMap((category) => category.pages);

/** A page that a row of another page opens. It is not in the side list. */
const innerPages = [
  {
    id: "licence",
    title: "Licence",
    render: () => <OwnLicencePage />,
    parent: { id: "about", title: "About" },
  },
  {
    id: "licences",
    title: "Open source licences",
    render: () => <LicencesPage />,
    parent: { id: "about", title: "About" },
  },
] as const;

export function SettingsWindow({ inUse }: { inUse: string }) {
  const { settings, setting } = useOverlays();
  const source = useSource();
  const [lastPage, setLastPage] = useState<SettingsPage>(settings ?? "general");
  if (settings !== null && settings !== lastPage) setLastPage(settings);
  const shown = settings ?? lastPage;
  const inner = innerPages.find((entry) => entry.id === shown);
  const page = inner ?? pages.find((entry) => entry.id === shown) ?? pages[0]!;
  const popup = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!setting) return;
    return revealSetting(() => content.current, setting.name);
  }, [setting]);
  const [beside, measure] = useListBeside();
  const [choosing, setChoosing] = useState(false);
  const [place, setPlace] = useState({ settings, setting });
  if (place.settings !== settings || place.setting !== setting) {
    setPlace({ settings, setting });
    setChoosing(false);
  }
  const listShown = beside || choosing;
  const pageShown = beside || !choosing;
  const turnTo = (list: boolean) => {
    if (beside) return;
    flushSync(() => setChoosing(list));
    popup.current
      ?.querySelector<HTMLElement>(list ? "[aria-current=page]" : `[${backMark}]`)
      ?.focus();
  };
  const initialFocus = () => {
    const wanted = getOverlays().setting;
    if (wanted) return settingControl(popup.current, wanted.name) ?? true;
    if (!getOverlays().focusAddProject) return beside || popup.current;
    return popup.current?.querySelector<HTMLElement>(`[${addProjectButtonMark}]`) ?? true;
  };
  return (
    <DialogFrame
      ref={(element) => {
        popup.current = element;
        return measure(element);
      }}
      initialFocus={initialFocus}
      open={settings !== null}
      onOpenChange={(open) => {
        if (!open) closeSettings();
      }}
      finalFocus={focusAfterClose}
      className="settings-layer flex-row overflow-hidden"
    >
      {listShown && (
        <SettingsSidebar
          page={inner?.parent.id ?? page.id}
          alone={!beside}
          onPage={() => turnTo(false)}
          onItem={() => setChoosing(false)}
        />
      )}
      {pageShown && (
        <div className="flex min-w-0 flex-1 flex-col">
          <AwayBar className="border-b border-line" />
          <div className="relative flex h-14 shrink-0 items-center px-5.5">
            <div
              className={cx(pageColumn, "flex items-center gap-1.5 pr-[clamp(0px,492px-50%,32px)]")}
            >
              {inner ? (
                <IconButton
                  autoFocus
                  label={`Back to ${inner.parent.title}`}
                  icon={<ArrowLeft aria-hidden />}
                  onClick={() => openSettings(inner.parent.id, inner.title)}
                />
              ) : (
                !beside && (
                  <IconButton
                    {...{ [backMark]: "" }}
                    label="All settings"
                    icon={<ArrowLeft aria-hidden />}
                    onClick={() => turnTo(true)}
                  />
                )
              )}
              <DialogTitle className="truncate text-heading">{page.title}</DialogTitle>
              {"machines" in page && page.machines && (
                <MachineScope own={page.machines === "own"} />
              )}
            </div>
            <div className="absolute right-2.5">
              <DialogCloseButton />
            </div>
          </div>
          <div
            ref={content}
            key={page.id === "connections" ? page.id : source.routeKey}
            className="min-h-0 flex-1 overflow-y-auto px-5.5 py-2"
          >
            <div className={pageColumn}>
              {setting?.because ? (
                <p className="py-1.5 text-small text-muted">{setting.because}</p>
              ) : null}
              {"machines" in page && page.machines === "all" && <LeftOut />}
              {page.render(inUse)}
            </div>
          </div>
        </div>
      )}
      <HelpDialogs inSettings />
    </DialogFrame>
  );
}

const backMark = "data-settings-back";

/** Whether the element is wide enough for both columns, and a ref callback that measures it. */
function useListBeside() {
  const [beside, setBeside] = useState(true);
  const measure = useCallback((element: HTMLElement | null) => {
    if (!element) return;
    const update = () => {
      const width = element.clientWidth;
      setBeside(width === 0 || width >= listBesideFrom);
    };
    update();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return [beside, measure] as const;
}

function SettingsSidebar({
  page,
  alone,
  onPage,
  onItem,
}: {
  page: SettingsPage;
  /** Whether it takes the whole window, with the page out of sight. */
  alone: boolean;
  onPage: () => void;
  /** After a single setting was opened, which takes the focus itself. */
  onItem: () => void;
}) {
  const show = (page: SettingsPage) => {
    showSettingsPage(page);
    if (page === "agents") leaveAgent();
    onPage();
  };
  const showItem = (item: SettingsItem) => {
    openSetting(item);
    onItem();
  };
  const [query, setQuery] = useState("");
  const terms = query.trim().toLowerCase().split(/\s+/);
  const items = findSettings(query);
  const categories = settingsCategories
    .map((category) => ({
      ...category,
      pages: category.pages.filter((entry) => {
        const text = [category.title, entry.title, searchTerms[entry.id]].join(" ").toLowerCase();
        return (
          terms.every((term) => text.includes(term)) || items.some((item) => item.page === entry.id)
        );
      }),
    }))
    .filter((category) => category.pages.length);
  return (
    <nav
      aria-label="Settings pages"
      className={cx(
        "flex flex-col gap-2 overflow-hidden bg-window px-3 py-3.5",
        alone ? "min-w-0 flex-1 rounded-dialog" : "w-60 shrink-0 rounded-l-dialog",
      )}
    >
      {alone && <AwayBar className="-mx-3 -mt-3.5 border-b border-line" />}
      {alone && (
        <div className="flex items-center justify-between pl-2.5">
          <DialogTitle className="text-heading">Settings</DialogTitle>
          <DialogCloseButton />
        </div>
      )}
      <label className="flex h-8.5 shrink-0 items-center gap-2 rounded-full bg-control px-3.5 text-ui text-muted has-focus-visible:outline-2 has-focus-visible:outline-accent">
        <Search aria-hidden className="size-3.5 shrink-0" />
        <input
          type="search"
          aria-label="Search settings"
          placeholder="Search settings"
          className="min-w-0 flex-1 bg-transparent text-primary outline-none placeholder:text-muted"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === "Escape" && query) {
              event.preventDefault();
              event.stopPropagation();
              setQuery("");
            }
            if (event.key !== "Enter") return;
            event.preventDefault();
            const page = categories[0]?.pages[0];
            const item = items.find((entry) => entry.page === page?.id);
            if (item) showItem(item);
            else if (page) show(page.id);
          }}
        />
      </label>
      <div className="flex min-h-0 flex-col gap-2 overflow-y-auto">
        {!categories.length && (
          <p role="status" className="px-2.5 text-small text-muted">
            No matching settings
          </p>
        )}
        {categories.map((category) => (
          <div
            key={category.title}
            className={cx("flex flex-col", !category.title && "border-t border-line pt-2")}
          >
            {category.title && (
              <h2 className="px-2.5 pb-1 text-small text-muted">{category.title}</h2>
            )}
            <ul className="flex flex-col gap-0.5">
              {category.pages.map((entry) => (
                <li key={entry.id}>
                  <Button
                    aria-current={entry.id === page ? "page" : undefined}
                    onClick={() => show(entry.id)}
                    className={cx(
                      "flex h-8.5 w-full items-center gap-2.5 rounded-row px-2.5",
                      "text-left text-ui text-muted transition-colors select-none hover:bg-hover hover:text-primary",
                      "aria-[current=page]:bg-chosen aria-[current=page]:text-primary",
                    )}
                  >
                    <entry.icon aria-hidden className="size-4 shrink-0 stroke-[1.75]" />
                    <span className="min-w-0 truncate">{entry.title}</span>
                  </Button>
                  {items.some((item) => item.page === entry.id) && (
                    <ul aria-label={`Settings on ${entry.title}`} className="flex flex-col">
                      {items
                        .filter((item) => item.page === entry.id)
                        .map((item) => (
                          <li key={item.name}>
                            <Button
                              onClick={() => showItem(item)}
                              className="flex min-h-7 w-full items-center rounded-row py-1 pr-2.5 pl-5 text-left text-small text-muted hover:bg-hover hover:text-primary"
                            >
                              {item.name}
                            </Button>
                          </li>
                        ))}
                    </ul>
                  )}
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    </nav>
  );
}

const searchTerms: Partial<Record<SettingsPage, string>> = {
  general:
    "appearance look theme colour color mode light dark font ui scale zoom size sidebar ask first group sessions icon lists project agent entries order hide forge bots automations",
  notifications: "alert sound badge icon approval question finished failed test",
  shortcuts: "keyboard hotkeys keys",
  dictation: "microphone speech input shortcut mode engine transcription models",
  "word-list": "vocabulary terms",
  "read-aloud": "speech voice speak listen text to speech tts kokoro speed code blocks sample",
  conversation: "voice conversation talk pause answers read full first part",
  projects: "trust default project trust new projects folders",
  worktrees:
    "worktree fetch folder branch prefix branch name semantic custom instructions cleanup clean up remove merged unused",
  connections:
    "machines computers rename name local remote ssh access port forwarding windows android pair phone",
  agents: "install sign in",
  sessions:
    "agent model thinking level fast automatic permission mode default new sessions usage limit reset continue snooze titles branch names power",
  mcp: "servers tools",
  "agent-tools": "subagent limits nesting agent access",
  about: "version update updates releases check for updates",
};
