import { Button } from "@base-ui/react/button";
import { useSource } from "../sessions";
import { useMachineName } from "../machines";
import { serviceNames, useVoiceChoice } from "../read-aloud";
import { providerNames } from "../dictation";
import { useSavedSetting } from "../saved-settings";
import { showSettingsPage } from "../shell";
import { useSpeechPlaces } from "./SpeechPlace";
import { settingNameMark } from "./reveal";
import {
  Activity,
  ChevronRight,
  AppWindow,
  AudioWaveform,
  Bell,
  BookA,
  BotMessageSquare,
  Folder,
  Globe,
  GitBranch,
  GitPullRequestArrow,
  Info,
  Keyboard,
  MessagesSquare,
  Mic,
  Plug,
  Router,
  Server,
  SlidersHorizontal,
  Volume2,
  Wrench,
  type LucideIcon,
} from "lucide-react";
import type { ReactNode } from "react";
import { AgentsPage } from "../agents";
import type { DesktopPlatform } from "../desktop";
import { DiagnosticsPage } from "../diagnostics";
import { GuestSettings } from "../guests";
import { HubPage, hubPages } from "../hub";
import { LicencesPage, OwnLicencePage } from "../licences";
import { McpPage } from "../mcp";
import type { SettingsPage } from "../shell";
import { BrowserPage } from "./BrowserPage";
import { AboutPage } from "./AboutPage";
import { AgentTools } from "./AgentTools";
import { ConnectionsPage } from "./ConnectionsPage";
import { ConversationPage } from "./ConversationPage";
import { DictationPage } from "./DictationPage";
import { GeneralPage } from "./GeneralPage";
import { GitTextPage } from "./GitTextPage";
import { WorktreesPage } from "./MachineWorktrees";
import { NotificationsPage } from "./NotificationsPage";
import { ProjectsPage } from "./ProjectsPage";
import { ReadAloudPage, useReadingPlaces } from "./ReadAloudPage";
import { SessionsPage } from "./SessionsPage";
import { ShortcutsPage } from "./ShortcutsPage";
import { WindowsPage } from "./WindowsPage";
import { WordListPage } from "./WordListPage";

export type Systems = readonly DesktopPlatform[];

/** Whether something for these systems is there on this one, which is undefined in a browser. */
export const existsOn = (systems: Systems | undefined, system: DesktopPlatform | undefined) =>
  !systems || (system !== undefined && systems.includes(system));

interface PageEntry {
  id: SettingsPage;
  icon: LucideIcon;
  title: string;
  /** Other words people may search it by. */
  terms?: string;
  /** The systems whose desktop app has the page. Without it, every app and a browser has it. */
  systems?: Systems;
  /** Keeps what it shows when another connection is chosen, because it holds them all. */
  holdsAll?: boolean;
  /** Whose settings the page holds: every connection's, or those of one at a time. */
  machines?: "all" | "own";
  /** Receives the connection the person works on. */
  render: (inUse: string) => ReactNode;
}

interface Category {
  title: string;
  pages: readonly PageEntry[];
}

export const speechPages = [
  {
    id: "dictation",
    icon: Mic,
    title: "Dictation",
    terms: "microphone speech input shortcut mode engine transcription models",
    render: () => <DictationPage />,
  },
  {
    id: "word-list",
    icon: BookA,
    title: "Word list",
    terms: "vocabulary terms",
    machines: "own",
    render: () => <WordListPage />,
  },
  {
    id: "read-aloud",
    icon: Volume2,
    title: "Read aloud",
    terms: "speech voice speak listen text to speech tts kokoro speed code blocks sample",
    render: () => <ReadAloudPage />,
  },
  {
    id: "conversation",
    icon: AudioWaveform,
    title: "Voice conversation",
    terms: "voice conversation talk pause answers read full first part",
    render: () => <ConversationPage />,
  },
] as const satisfies readonly PageEntry[];

/**
 * The categories in order. A category with no pages is not shown, and one with no title shows
 * its pages without a heading, apart from the categories above it.
 */
const categories: readonly Category[] = [
  {
    title: "App",
    pages: [
      {
        id: "general",
        icon: SlidersHorizontal,
        title: "General",
        terms:
          "appearance look theme colour color mode light dark font ui scale zoom size sidebar ask first group sessions icon lists folder project agent entries order hide forge bots automations",
        render: () => <GeneralPage />,
      },
      {
        id: "notifications",
        icon: Bell,
        title: "Notifications",
        terms: "alert sound badge icon approval question finished failed test",
        render: () => <NotificationsPage />,
      },
      {
        id: "browser",
        icon: Globe,
        title: "Browser",
        systems: ["linux", "windows", "macos"],
        render: () => <BrowserPage />,
      },
      {
        id: "shortcuts",
        icon: Keyboard,
        title: "Keyboard shortcuts",
        terms: "keyboard hotkeys keys",
        render: () => <ShortcutsPage />,
      },
    ],
  },
  {
    title: "Voice",
    pages: [
      {
        id: "speech",
        icon: Mic,
        title: "Dictation and voice",
        render: () => <SpeechPage />,
      },
      ...speechPages,
    ],
  },
  {
    title: "Workspace",
    pages: [
      {
        id: "projects",
        icon: Folder,
        title: "Folders",
        terms: "trust default folder project trust new folders projects place",
        machines: "all",
        render: () => <ProjectsPage />,
      },
      {
        id: "worktrees",
        icon: GitBranch,
        title: "Worktrees",
        terms:
          "worktree fetch folder branch prefix branch name semantic custom instructions cleanup clean up remove merged unused",
        machines: "all",
        render: () => <WorktreesPage />,
      },
      {
        id: "commits",
        icon: GitPullRequestArrow,
        title: "Commits and PRs",
        terms:
          "commit message pull request text rules conventional commits template ticket co-author co-authored-by attribution credit merge squash default branch auto pull keep up to date",
        machines: "all",
        render: () => <GitTextPage />,
      },
      {
        id: "connections",
        icon: Server,
        title: "Connections",
        terms: "machines computers rename name local remote ssh android pair phone",
        holdsAll: true,
        render: () => <ConnectionsPage />,
      },
      {
        id: "hub",
        icon: Router,
        title: "Hub",
        terms: "phone notifications notices always on server collect sleep background",
        holdsAll: true,
        render: () => <HubPage guests={<GuestSettings />} />,
      },
      {
        id: "windows",
        icon: AppWindow,
        title: "Windows",
        terms:
          "run the server in native this computer wsl linux phones public networks organisations firewall port forwarding tray startup uninstall removing",
        systems: ["windows"],
        holdsAll: true,
        render: () => <WindowsPage />,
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
        terms: "install sign in",
        render: (inUse) => <AgentsPage inUse={inUse} />,
      },
      {
        id: "sessions",
        icon: MessagesSquare,
        title: "Sessions",
        terms:
          "agent model thinking level fast automatic permission mode default folder approvals revoke new sessions messages skills slash suggestions return key enter send new line usage limit reset continue snooze choices remind later titles branch names power",
        machines: "all",
        render: () => <SessionsPage />,
      },
      {
        id: "mcp",
        icon: Plug,
        title: "MCP servers",
        terms: "servers tools",
        machines: "own",
        render: () => <McpPage />,
      },
      {
        id: "agent-tools",
        icon: Wrench,
        title: "Agent tools",
        terms: "subagent limits nesting agent access",
        machines: "all",
        render: () => <AgentTools />,
      },
    ],
  },
  {
    title: "",
    pages: [
      {
        id: "diagnostics",
        icon: Activity,
        title: "Diagnostics",
        terms:
          "slow failed failures error errors log logs telemetry performance speed time record debug problems",
        holdsAll: true,
        render: () => <DiagnosticsPage />,
      },
      {
        id: "about",
        icon: Info,
        title: "About",
        terms: "version update updates releases check for updates",
        render: () => <AboutPage />,
      },
    ],
  },
];

/** A page that a row of another page opens. It is not in the side list. */
export const innerPages = [
  ...Object.entries(hubPages).map(
    ([title, id]) =>
      ({
        id,
        title,
        holdsAll: true,
        render: () => <HubPage guests={<GuestSettings />} />,
        parent: { id: "hub", title: "Hub" },
      }) as const,
  ),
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

/** The categories with the pages that exist on the system. */
export const categoriesOn = (system: DesktopPlatform | undefined): Category[] =>
  categories.map((category) => ({
    ...category,
    pages: category.pages.filter((page) => existsOn(page.systems, system)),
  }));

export const pagesOn = (system: DesktopPlatform | undefined) =>
  categoriesOn(system).flatMap((category) => category.pages);

function SpeechPage() {
  const { choice, model, cloud, differs } = useSpeechPlaces();
  const voice = useVoiceChoice();
  const reading = useReadingPlaces(voice);
  const name = useMachineName(useSource().machineId ?? "local");
  const [pause] = useSavedSetting("conversation.pause");
  const [read] = useSavedSetting("conversation.read");
  const descriptions = {
    dictation: differs
      ? "Varies by computer"
      : choice.cloud
        ? `${choice.provider ? providerNames[choice.provider] : "Cloud service"} through ${cloud.inSentence}`
        : `Model on ${model.inSentence}`,
    "word-list": `Personal words on ${name ?? "this connection"}`,
    "read-aloud":
      voice.kind === "device"
        ? "This device's voice"
        : voice.kind === "cloud"
          ? `${voice.service ? serviceNames[voice.service] : "Cloud service"} through ${reading.sentence}`
          : `Model on ${reading.sentence}`,
    conversation: `${pause / 1000} s pause · ${read === "first" ? "First part only" : "Full answers"}`,
  };
  return speechPages.map(({ id, title, icon: Icon }) => (
    <div key={id} {...{ [settingNameMark]: title }}>
      <Button
        onClick={() => showSettingsPage(id, "speech")}
        className="flex w-full items-center gap-3 rounded-row px-3 py-3 text-left hover:bg-hover"
      >
        <Icon aria-hidden className="size-4 shrink-0 text-muted" />
        <span className="min-w-0 flex-1 text-ui">
          {title}
          <span className="block truncate text-small text-muted">{descriptions[id]}</span>
        </span>
        <ChevronRight aria-hidden className="size-4 shrink-0 text-muted" />
      </Button>
    </div>
  ));
}
