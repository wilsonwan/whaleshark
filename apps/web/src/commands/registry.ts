import {
  openForge,
  writeActions,
  forgeActions,
  forgeFocus,
  tabs,
  type Tab,
} from "../forge/navigation";
import { automationsMachine, scheduleMachine } from "../sessions/current";
import { moveAvailable, moveOpened } from "../worktrees/move-command";
import { announceUpdate } from "../update";
import { canCheck, check, downloadAction } from "../update/current";
import { showToolsTab, toolsPaneFits } from "../shell/tools-tab";
import { focusedSendNext } from "./send-next";
import { threadActs } from "./thread-acts";
import { canHaveSideChat, openSideChat, sideChatField } from "../side-chat";
import { showFiles, searchFiles, refreshFiles, treeTarget, searchTarget } from "../files";
import { dictationShortcut } from "../dictation/display";
import { canDictate, pressDictation, toggleDictation } from "../dictation/shortcut";
import {
  agentPickerAvailable,
  openAgentPicker,
  pickerAvailable,
  type PickerChoice,
} from "../agent-line/picker";
import { canCompact } from "../agent-line/compact";
export { openAfterSend } from "../requests/navigation";
import { focusRequestAfterPalette, hasNextRequest, openNextRequest } from "../requests/navigation";
import {
  chooseVisit,
  commandSource,
  currentConversationId,
  entryNamed,
  families,
  hasFeature,
  hasListedRows,
  displayTitle,
  isCoordinatorChat,
  lastVisit,
  openListed,
  ready,
  restartAction,
  restartAgent,
  rowAt,
  rowBeside,
  runningBelow,
} from "../sessions";
import { plainText } from "../git";
import { stopAgent } from "../composer/StopDialog";
import { actOnOpenSession, canActOnOpenSession } from "../sessions/open-actions";
import { draftFor, sessionDraft } from "../composer/drafts";
import { composerOf, focusComposer, isMessageBox } from "../composer/focus";
import {
  publishTarget,
  canPublish,
  showPublish,
  canRefreshPullRequest,
  refreshPullRequest,
  pullRequestUrl,
  openPullRequest,
  commitTarget,
  fetchGit,
  filesTarget,
  gitCommandAvailable,
  pullGit,
  pushGit,
  pushTitle,
  refreshGit,
  showGitCommit,
  showGitFiles,
} from "../git/commands";
import {
  canGoBack,
  canGoForward,
  currentView,
  getHistory,
  goBack,
  goForward,
  showView,
} from "../history/history";
import { cliConversationsFeature } from "@whaleshark/protocol";
import { capabilitiesOf, newMachine, memoryFor, newSessionKey } from "../new-session";
import {
  readBindings,
  type Bindings,
  readSavedSetting,
  writeSavedSetting,
} from "../saved-settings/store";
import {
  canCreate,
  canClose,
  canSwitch,
  newTerminal,
  closeTerminal,
  switchTerminal,
  toggleTerminals,
  terminalFocus,
} from "../terminals";
import { showsDark, systemDark } from "../theme";
import { projectOnPage, toggleProjectPane } from "../layout";
import { toggleSidebar, toggleTools } from "../layout/layout";
import {
  agentRunning,
  cleanupTarget,
  currentConversation,
  openedSession,
} from "../sessions/current";
import {
  canStartProject,
  getOverlays,
  openAddProject,
  openCleanup,
  openCli,
  openFilePalette,
  openNewProject,
  openPalette,
  openSettings,
  openSettingsOnce,
  reopenedFocus,
  reopenTab,
} from "../shell";
import { openHelp } from "../help/dialogs";
import { layerVisible } from "../ui/dialog-open";
import { columnFocus } from "../ui/ListDetail";
import { hasOpenThread, switchChatAndThread } from "./chat-or-thread";
import { acceptsFocus, overlap, placeIds } from "./choices";
import { differentKeys, keysInPlace, sameKeys } from "./chosen-keys";
import { currentFolderCommands, folderCommands } from "./folder-commands";
import { isFolderCommand } from "./folder-id";
import { isCovered } from "./covered";
import { isInDesktopApp } from "./in-desktop";
import { applies, readRule, type Context } from "./conditions";
import { windowContext } from "./shortcut-context";
import { goToPart } from "./window-parts";
import { eventKey, matchesShortcut, withoutShift, type KeyEventLike } from "./shortcuts";

export interface Command {
  id: string;
  title: string;
  /** More words the palette matches on. */
  words?: readonly string[];
  /** Written as shown, such as "Ctrl+Alt+B". */
  shortcut?: string;
  normalShortcut?: string;
  available: () => boolean;
  /** When temporarily unavailable, the reason to show in the palette. */
  refusal?: () => string | undefined;
  run: () => void;
  press?: (event: KeyEventLike) => void;
  /** In place of `run` when Ctrl or Alt is held with its key and their release will be seen. */
  hold?: (event: KeyEventLike) => void;
  /** Whether a web page gives the keyboard back to the window when the keys are pressed in it. */
  release?: true;
  /** Whether Ctrl+K leaves it out. */
  unlisted?: true;
  focusAfter?: () => HTMLElement | null;
}

/** A command that can have keys of its own. */
export interface AppCommand extends Command {
  /** All its keys in use, the first one first. */
  shortcuts: readonly string[];
}

function cliTarget() {
  const root = commandSource();
  if (!root) return;
  const view = currentView(getHistory());
  if (view.kind === "project") {
    const state = root.getState();
    const entry = entryNamed(state?.projects ?? [], view.id);
    const targets = entry?.projects.filter(({ machine }) => {
      const computer = state?.machines.find((m) => m.id === machine);
      return !root.forMachine || (computer?.active && ready(computer.connection));
    });
    const project = targets?.find((p) => p.machine === state?.filter) ?? targets?.[0];
    if (!project) return;
    const source = root.forMachine?.(project.machine) ?? root;
    if (!hasFeature(source.getConnection(), cliConversationsFeature)) return;
    return { source, folder: project.path };
  }
  const current = openedSession();
  const machine =
    view.kind === "new" ? newMachine() : (current?.session.machine ?? scheduleMachine());
  const source = root.forMachine?.(machine) ?? root;
  const connection = source.getConnection();
  if (!ready(connection) || !hasFeature(connection, cliConversationsFeature)) return;
  const project = current?.session.project ?? memoryFor(machine).project;
  const folder = source
    .getState()
    ?.projects.find((p) => p.id === project && p.machine === machine && !p.withoutFolder)?.path;
  return { source, folder };
}

const runningBelowCurrent = () => {
  const current = currentConversation();
  return (
    !!current &&
    runningBelow(families(current.source.getState()?.sessions), current.session.id).length > 0
  );
};

/** Whom a command acts on. Undefined on the page of a session, where nobody else can be meant. */
function namedTarget() {
  const session = currentConversation()?.session;
  if (!session || openedSession()) return;
  return isCoordinatorChat(session.id)
    ? { coordinator: true, name: "the coordinator" }
    : { coordinator: false, name: `“${plainText(displayTitle(session.title))}”` };
}

const always = () => true;

function pickerCommand(picker: PickerChoice, title: string, shortcut: string): Command {
  return {
    id: "composer." + picker,
    title,
    shortcut,
    available: () => pickerAvailable(picker),
    run: () => openAgentPicker(picker),
  };
}

function goToSession(id: string | undefined) {
  if (id === undefined) return;
  openListed(id, () => {
    const from = document.activeElement;
    if (from instanceof HTMLElement && !from.closest('[role="dialog"]')) from.blur();
    focusComposer(id);
  });
}

/** A browser keeps Ctrl+Tab and Ctrl+Shift+Tab for its own tabs. */
const besideCommand = (id: string, title: string, step: 1 | -1, keys: string): Command => ({
  id,
  title,
  words: ["session", "list", "switch", step === 1 ? "down" : "up"],
  get shortcut() {
    return isInDesktopApp() ? keys : undefined;
  },
  available: hasListedRows,
  run: () => goToSession(rowBeside(step)),
  focusAfter: shownComposer,
});

/** A browser keeps F6 to reach its own address bar. */
const partCommand = (id: string, title: string, step: 1 | -1, keys: string): Command => ({
  id,
  title,
  words: ["focus", "sidebar", "conversation", "message box", "side panel", "move"],
  get shortcut() {
    return isInDesktopApp() ? keys : undefined;
  },
  available: () => !isCovered(),
  run: () => goToPart(step, shownComposer()),
  release: true,
  unlisted: true,
});

const definitions: readonly Command[] = [
  {
    id: "palette.open",
    title: "Command palette",
    words: ["search", "commands", "find"],
    shortcut: "Ctrl+K",
    available: () => !getOverlays().palette,
    run: openPalette,
  },
  {
    id: "settings.open",
    title: "Open settings",
    words: ["preferences", "options", "appearance"],
    shortcut: "Ctrl+,",
    available: always,
    run: () => (announceUpdate() ? openSettingsOnce("about") : openSettings()),
  },
  {
    id: "settings.shortcuts",
    title: "Open keyboard shortcuts in Settings",
    words: ["settings", "keys", "keybindings", "hotkeys"],
    available: always,
    run: () => openSettings("shortcuts"),
  },
  {
    id: "settings.projects",
    title: "Open folder settings",
    words: ["settings", "folders", "projects", "workspace"],
    available: always,
    run: () => openSettings("projects"),
  },
  {
    id: "settings.worktrees",
    title: "Open worktree settings",
    words: ["settings", "cleanup", "branch", "prefix", "folder"],
    available: always,
    run: () => openSettings("worktrees"),
  },
  {
    id: "settings.commits",
    title: "Open commit and pull request settings",
    words: ["settings", "message", "template", "conventional", "PR"],
    available: always,
    run: () => openSettings("commits"),
  },
  {
    id: "settings.about",
    title: "Open about",
    words: ["settings", "version", "updates", "releases"],
    available: always,
    run: () => openSettings("about"),
  },
  {
    id: "help.shortcuts",
    title: "Show keyboard shortcuts",
    words: ["help", "keys", "hotkeys", "cheat sheet"],
    shortcut: "Ctrl+/",
    available: always,
    run: () => openHelp("shortcuts"),
    focusAfter: () => null,
  },
  {
    id: "help.notes",
    title: "What's new",
    words: ["help", "release notes", "changelog", "version"],
    available: always,
    run: () => openHelp("notes"),
    focusAfter: () => null,
  },
  {
    id: "help.report",
    title: "Report a problem",
    words: ["help", "bug", "issue", "feedback"],
    available: always,
    run: () => openHelp("report"),
    focusAfter: () => null,
  },
  {
    id: "update.check",
    title: "Check for updates",
    available: () => canCheck(),
    run: () => {
      check();
      openSettings("about");
    },
  },
  {
    id: "update.download",
    title: "Download and restart",
    available: () => !!downloadAction(),
    run: () => {
      downloadAction()?.();
      openSettings("about");
    },
  },
  {
    id: "project.add",
    title: "Add folder",
    words: ["new", "project", "open", "workspace", "browse"],
    available: always,
    run: () => openAddProject(),
  },
  {
    id: "project.github",
    title: "Add repository from GitHub",
    words: ["clone", "project", "folder", "repo", "git", "url", "download", "new"],
    available: always,
    run: () => openAddProject(),
  },
  {
    id: "missions.new",
    title: "New project",
    words: ["create", "start", "coordinator", "goal"],
    available: canStartProject,
    run: () => openNewProject(),
    focusAfter: () => null,
  },
  {
    id: "missions.open",
    title: "Open projects",
    words: ["project", "coordinator", "goal"],
    available: always,
    run: () => showView({ kind: "missions" }),
  },
  {
    id: "webhooks.open",
    title: "Open webhooks",
    words: ["deliveries", "automation"],
    available: always,
    run: () => showView({ kind: "webhooks", machine: scheduleMachine() }),
  },
  {
    id: "schedules.open",
    title: "Open automations",
    words: ["schedule", "schedules", "scheduled", "timer", "repeat"],
    available: always,
    run: () => showView({ kind: "schedules", machine: automationsMachine() }),
    focusAfter: () => columnFocus(document) ?? null,
  },
  {
    id: "bots.open",
    title: "Open bots",
    available: always,
    run: () => showView({ kind: "coming-soon", feature: "bots" }),
  },
  {
    id: "session.cli",
    title: "Continue from the command line",
    words: ["terminal", "cli", "resume"],
    available: () => !!cliTarget(),
    run: () => {
      const target = cliTarget();
      if (target) openCli(target.source, target.folder);
    },
  },
  {
    id: "session.new",
    title: "New session",
    words: ["start", "create", "chat", "task", "agent"],
    shortcut: "Ctrl+N",
    available: always,
    run: () => {
      showView({ kind: "new" });
      focusComposer(newSessionKey);
    },
    focusAfter: () => composerOf(newSessionKey),
  },
  ...placeIds.map((id, index) => ({
    id,
    title: `Go to session ${index + 1}`,
    words: ["list", "number", "switch"],
    shortcut: `Ctrl+${index + 1}`,
    available: always,
    run: () => goToSession(rowAt(index + 1)),
    focusAfter: shownComposer,
    unlisted: true as const,
  })),
  besideCommand("session.next", "Next session", 1, "Ctrl+Tab"),
  besideCommand("session.previous", "Previous session", -1, "Ctrl+Shift+Tab"),
  {
    id: "session.recent",
    title: "Last visited session",
    words: ["recent", "back", "switch", "before"],
    shortcut: "Ctrl+E",
    available: () => lastVisit() !== undefined,
    run: () => goToSession(lastVisit()),
    hold: (event) =>
      chooseVisit(
        {
          ctrl: event.ctrlKey,
          alt: event.altKey,
          shift: event.shiftKey,
          key: eventKey(event),
        },
        goToSession,
      ),
    focusAfter: shownComposer,
  },
  {
    id: "session.nextRequest",
    title: "Next request",
    shortcut: "Ctrl+Alt+U",
    words: ["session", "needs you", "waiting", "approval", "question", "trust", "secret"],
    available: hasNextRequest,
    run: () => openNextRequest(),
    focusAfter: focusRequestAfterPalette,
  },
  {
    id: "settings.connections",
    title: "Open connections",
    words: ["machine", "computer", "server", "ssh", "remote", "settings", "manage connections"],
    shortcut: "Ctrl+Shift+M",
    available: always,
    run: () => openSettings("connections"),
  },
  {
    id: "layout.sidebar",
    title: "Hide or show the sidebar",
    words: ["toggle", "left"],
    shortcut: "Ctrl+B",
    available: always,
    run: () => toggleSidebar(toolsPaneFits(currentView(getHistory()))),
  },
  {
    id: "layout.tools",
    title: "Side panel",
    words: ["toggle", "show", "hide", "tools", "pane", "right"],
    shortcut: "Ctrl+Alt+B",
    available: () => projectOnPage() !== null || toolsPaneFits(currentView(getHistory())),
    run: () => (projectOnPage() === null ? toggleTools() : toggleProjectPane()),
  },
  {
    id: "tools.reopen",
    title: "Bring back the closed tab",
    words: ["reopen", "undo", "side", "panel", "tools"],
    get shortcut() {
      return isInDesktopApp() ? "Ctrl+Shift+T" : undefined;
    },
    available: () => openedSession() !== null && toolsPaneFits(currentView(getHistory())),
    run: reopenTab,
    focusAfter: reopenedFocus,
    release: true,
  },
  partCommand("focus.next", "Next part of the window", 1, "F6"),
  partCommand("focus.previous", "Previous part of the window", -1, "Shift+F6"),
  {
    id: "layout.thread",
    title: "Switch between the chat and the thread",
    words: ["project", "coordinator", "message", "focus"],
    shortcut: "Ctrl+Alt+J",
    available: hasOpenThread,
    run: () => switchChatAndThread(composerOf, () => getOverlays().palette),
    focusAfter: () => null,
  },
  {
    id: "thread.previous",
    title: "Previous thread",
    words: ["project", "list", "up", "before"],
    shortcut: "Alt+PageUp",
    available: () => threadActs()?.isBesideChat() ?? false,
    run: () => threadActs()?.step(-1),
    focusAfter: () => null,
  },
  {
    id: "thread.next",
    title: "Next thread",
    words: ["project", "list", "down", "after"],
    shortcut: "Alt+PageDown",
    available: () => threadActs()?.isBesideChat() ?? false,
    run: () => threadActs()?.step(1),
    focusAfter: () => null,
  },
  {
    id: "thread.resolve",
    get title() {
      return threadActs()?.isTargetResolved() ? "Open the thread again" : "Resolve the thread";
    },
    words: ["project", "done", "finish", "reopen", "close"],
    shortcut: "Ctrl+Alt+Enter",
    available: () => threadActs()?.hasTarget() ?? false,
    run: () => threadActs()?.toggleResolved(),
  },
  {
    id: "layout.bottom",
    title: "Terminal",
    words: ["toggle", "show", "hide", "bottom", "pane", "panel"],
    shortcut: "Ctrl+`",
    available: always,
    run: toggleTerminals,
    focusAfter: terminalFocus,
  },
  {
    id: "terminal.new",
    title: "New terminal",
    shortcut: "Ctrl+Shift+`",
    available: canCreate,
    run: newTerminal,
    focusAfter: terminalFocus,
  },
  { id: "terminal.close", title: "Close terminal", available: canClose, run: closeTerminal },
  {
    id: "terminal.next",
    title: "Next terminal",
    shortcut: "Ctrl+PageDown",
    available: canSwitch,
    run: () => switchTerminal(1),
    focusAfter: terminalFocus,
  },
  {
    id: "terminal.previous",
    title: "Previous terminal",
    shortcut: "Ctrl+PageUp",
    available: canSwitch,
    run: () => switchTerminal(-1),
    focusAfter: terminalFocus,
  },
  {
    id: "history.back",
    title: "Go back",
    words: ["history", "previous", "view"],
    shortcut: "Alt+Left",
    available: canGoBack,
    run: goBack,
  },
  {
    id: "history.forward",
    title: "Go forward",
    words: ["history", "next", "view"],
    shortcut: "Alt+Right",
    available: canGoForward,
    run: goForward,
  },
  {
    id: "appearance.themes",
    title: "Choose a colour theme",
    words: ["look", "color", "appearance", "settings"],
    shortcut: "Ctrl+Alt+A",
    available: always,
    run: () => openSettings("general", "Light theme"),
  },
  {
    id: "appearance.cycle",
    title: "Cycle dark, system and light modes",
    words: ["theme", "colour", "color", "appearance"],
    shortcut: "Ctrl+Alt+Shift+A",
    available: always,
    run: () => {
      const next = { dark: "system", system: "light", light: "dark" } as const;
      writeSavedSetting("theme", next[readSavedSetting("theme")]);
    },
  },
  {
    id: "appearance.switch",
    title: "Switch between light and dark",
    words: ["theme", "mode", "colour", "color", "appearance", "toggle"],
    available: always,
    run: () =>
      writeSavedSetting(
        "theme",
        showsDark(readSavedSetting("theme"), systemDark()) ? "light" : "dark",
      ),
  },
  {
    id: "appearance.light",
    title: "Use light mode",
    words: ["theme", "colour", "color", "appearance"],
    available: () => readSavedSetting("theme") !== "light",
    run: () => writeSavedSetting("theme", "light"),
  },
  {
    id: "appearance.dark",
    title: "Use dark mode",
    words: ["theme", "colour", "color", "appearance"],
    available: () => readSavedSetting("theme") !== "dark",
    run: () => writeSavedSetting("theme", "dark"),
  },
  {
    id: "appearance.system",
    title: "Use the system colour scheme",
    words: ["theme", "mode", "color", "appearance", "automatic"],
    available: () => readSavedSetting("theme") !== "system",
    run: () => writeSavedSetting("theme", "system"),
  },
  {
    id: "session.moveToWorktree",
    title: "Move to worktree…",
    available: moveAvailable,
    run: moveOpened,
    focusAfter: () => null,
  },
  {
    id: "session.changes",
    title: "Show changes",
    words: ["session", "diff", "edits", "files"],
    available: gitCommandAvailable,
    run: () => showToolsTab("changes"),
  },
  {
    id: "session.subagents",
    title: "Show subagents",
    words: ["session", "agents", "tasks"],
    available: () => openedSession() !== null,
    run: () => showToolsTab("subagents"),
  },
  {
    id: "session.sendNext",
    title: "Send and go to next",
    words: ["start", "another", "background", "new", "session"],
    shortcut: "Ctrl+Shift+Enter",
    available: () => !!focusedSendNext(),
    run: () => focusedSendNext()?.(),
  },
  {
    id: "session.sideChat",
    title: "Side chat",
    words: ["session", "ask", "question", "beside", "quick"],
    shortcut: "Ctrl+Shift+S",
    available: () => {
      const opened = openedSession();
      return (
        opened !== null &&
        canHaveSideChat(opened.session, capabilitiesOf(opened.source, opened.session.agent))
      );
    },
    run: openSideChat,
    focusAfter: sideChatField,
  },
  {
    id: "session.archive",
    title: "Archive this session",
    words: ["session", "hide", "done", "remove"],
    available: () => canActOnOpenSession("archive"),
    run: () => actOnOpenSession("archive"),
  },
  {
    id: "session.stop",
    get title() {
      const stop = `Stop ${namedTarget()?.name ?? "the agent"}`;
      return runningBelowCurrent() ? `${stop} and running subagents` : stop;
    },
    words: ["session", "agent", "interrupt", "cancel", "halt", "reply"],
    available: () => {
      const current = currentConversation();
      return (
        current !== null &&
        ready(current.source.getConnection()) &&
        (agentRunning(current.session) || runningBelowCurrent())
      );
    },
    run: stopAgent,
  },
  pickerCommand("model", "Agent and model…", "Ctrl+Alt+1"),
  pickerCommand("effort", "Effort and speed…", "Ctrl+Alt+2"),
  pickerCommand("permissions", "Permission mode…", "Ctrl+Alt+3"),
  {
    id: "session.switchAgent",
    title: "Switch agent…",
    available: agentPickerAvailable,
    run: openAgentPicker,
  },
  {
    id: "session.restartAgent",
    title: "Restart agent",
    words: ["session", "reload", "skills"],
    available: () => {
      const action = restartAction(openedSession());
      return !!action && !action.refusal;
    },
    refusal: () => restartAction(openedSession())?.refusal,
    run: () => void restartAgent(openedSession()),
  },
  {
    id: "session.compact",
    get title() {
      const target = namedTarget();
      if (!target) return "Compact the conversation";
      return target.coordinator
        ? `Compact the conversation with ${target.name}`
        : `Compact ${target.name}`;
    },
    words: ["session", "conversation", "summarise", "summarize", "context", "shrink", "reduce"],
    available: () => {
      const current = currentConversation();
      return (
        current !== null &&
        canCompact(current.session, capabilitiesOf(current.source, current.session.agent))
      );
    },
    run: () => {
      const current = currentConversation();
      if (!current) return;
      const { id } = current.session;
      const draft = sessionDraft(current.source, id);
      void current.source.compact(id).then((outcome) => {
        if (!outcome.ok) draft.update({ failure: outcome.failure.message });
      });
    },
  },
  {
    id: "session.dictate",
    title: "Dictate",
    words: ["voice", "microphone", "speech"],
    shortcut: dictationShortcut,
    available: canDictate,
    run: toggleDictation,
    press: pressDictation,
  },
  {
    id: "settings.dictation",
    title: "Open dictation settings",
    words: ["settings", "voice", "speech", "transcription"],
    available: always,
    run: () => openSettings("dictation"),
  },
  {
    id: "settings.word-list",
    title: "Open word list",
    words: ["settings", "voice", "dictation", "spellings"],
    available: always,
    run: () => openSettings("word-list"),
  },
  {
    id: "settings.agents",
    title: "Open agent settings",
    words: ["install", "update", "sign in", "workspace"],
    available: always,
    run: () => openSettings("agents"),
  },
  {
    id: "settings.mcp",
    title: "Open MCP servers",
    words: ["workspace", "credentials", "gateway"],
    available: always,
    run: () => openSettings("mcp"),
  },
  {
    id: "settings.agent-tools",
    title: "Open agent tools",
    words: ["settings", "subagent", "limits"],
    available: always,
    run: () => openSettings("agent-tools"),
  },
  {
    id: "browser.show",
    title: "Show browser",
    words: ["port", "forward"],
    available: () => openedSession() !== null,
    run: () => showToolsTab("browser"),
  },
  {
    id: "files.show",
    title: "Show files",
    shortcut: "Ctrl+Shift+E",
    available: () => openedSession() !== null,
    run: showFiles,
    focusAfter: treeTarget,
  },
  {
    id: "files.go",
    title: "Go to file",
    shortcut: "Ctrl+P",
    available: always,
    run: openFilePalette,
  },
  {
    id: "files.search",
    title: "Search in files",
    shortcut: "Ctrl+Shift+F",
    available: () => openedSession() !== null,
    run: searchFiles,
    focusAfter: searchTarget,
  },
  {
    id: "files.refresh",
    title: "Files: Refresh",
    available: () => openedSession() !== null,
    run: refreshFiles,
  },
  {
    id: "git.show",
    title: "Show Git",
    words: ["source control", "branch", "changes", "files", "diff", "status", "tools"],
    shortcut: "Ctrl+Shift+G",
    available: gitCommandAvailable,
    run: showGitFiles,
    focusAfter: filesTarget,
  },
  {
    id: "git.refresh",
    title: "Git: Refresh",
    words: ["status", "reload", "changes", "read"],
    available: gitCommandAvailable,
    run: refreshGit,
  },
  {
    id: "git.fetch",
    title: "Git: Fetch",
    words: ["remote", "download", "origin"],
    available: gitCommandAvailable,
    run: fetchGit,
  },
  {
    id: "git.pull",
    title: "Git: Pull",
    words: ["remote", "download", "upstream", "merge"],
    available: gitCommandAvailable,
    run: pullGit,
  },
  {
    id: "git.push",
    get title() {
      return pushTitle();
    },
    words: ["remote", "upload", "origin"],
    available: gitCommandAvailable,
    run: pushGit,
  },
  {
    id: "git.commit",
    title: "Git: Commit",
    words: ["message", "stage", "staged", "save"],
    available: gitCommandAvailable,
    run: showGitCommit,
    focusAfter: commitTarget,
  },
  {
    id: "git.publish",
    title: "Git: Publish",
    available: canPublish,
    run: showPublish,
    focusAfter: publishTarget,
  },
  {
    id: "git.refreshPullRequest",
    title: "Git: Refresh pull request",
    available: canRefreshPullRequest,
    run: refreshPullRequest,
  },
  {
    id: "git.openPullRequest",
    title: "Git: Open pull request on GitHub",
    available: () => !!pullRequestUrl(),
    run: openPullRequest,
  },
  {
    id: "worktrees.cleanup",
    title: "Clean up worktrees…",
    words: ["cleanup", "merged", "idle"],
    available: () => cleanupTarget() !== null,
    run: () => {
      const target = cleanupTarget();
      if (target) openCleanup(target);
    },
  },
  {
    id: "forge.open",
    title: "Forge",
    words: ["open", "github"],
    available: always,
    run: () => openForge(),
    focusAfter: forgeFocus,
  },
  ...Object.entries(tabs).map(([tab, label]) => ({
    id: "forge." + tab,
    title: "Forge: " + label,
    ...(tab === "pullRequests" && { words: ["pull requests"] }),
    available: always,
    run: () => openForge(tab as Tab),
    focusAfter: forgeFocus,
  })),
  {
    id: "forge.search",
    title: "Forge: Search",
    shortcut: "Ctrl+F",
    available: () => !!forgeActions()?.search,
    run: () => forgeActions()?.search?.()?.focus(),
    focusAfter: () => forgeActions()?.search?.() ?? null,
  },
  {
    id: "forge.refresh",
    title: "Forge: Refresh",
    shortcut: "F5",
    available: () => !!forgeActions(),
    run: () => forgeActions()?.refresh(),
  },
  {
    id: "forge.external",
    title: "Forge: Open on GitHub",
    available: () => !!forgeActions()?.external,
    run: () => forgeActions()?.external?.(),
  },
  {
    id: "forge.newIssue",
    title: "Forge: New issue",
    available: () => !!writeActions()?.newIssue,
    run: () => writeActions()?.newIssue?.(),
    focusAfter: () =>
      document.querySelector<HTMLElement>('[data-column="list"] [data-forge-form] input'),
  },
  {
    id: "forge.comment",
    title: "Forge: Comment",
    available: () => !!writeActions()?.comment,
    run: () => writeActions()?.comment?.(),
    focusAfter: () =>
      document.querySelector<HTMLElement>('[data-column="detail"] [data-forge-form] textarea'),
  },
  {
    id: "forge.review",
    title: "Forge: Review",
    available: () => !!writeActions()?.review,
    run: () => writeActions()?.review?.(),
    focusAfter: () =>
      document.querySelector<HTMLElement>(
        '[data-column="detail"] [data-forge-form] :is(textarea, [role=combobox])',
      ),
  },
  {
    id: "forge.merge",
    title: "Forge: Merge",
    available: () => !!writeActions()?.merge,
    run: () => writeActions()?.merge?.(),
    focusAfter: () =>
      document.querySelector<HTMLElement>(
        '[data-column="detail"] [data-forge-form] :is(textarea, [role=combobox])',
      ),
  },
  {
    id: "forge.rerunFailed",
    title: "Forge: Rerun failed jobs",
    available: () => !!writeActions()?.rerunFailed,
    run: () => writeActions()?.rerunFailed?.(),
  },
  {
    id: "forge.start",
    title: "Forge: Start session from this",
    available: () => !!forgeActions()?.start,
    run: () => forgeActions()?.start?.(),
  },
];

/** The usual key of a command, unless the command does without it for now. */
function usualKeys(id: string, shortcut: string | undefined, choices: Bindings) {
  if (id !== "session.sendNext" || !shortcut) return shortcut;
  const isElsewhere =
    Object.keys(choices).some(
      (place) =>
        isFolderCommand(place) &&
        keysInPlace(place, choices).some(({ keys, when }) => !when && sameKeys(keys, shortcut)),
    ) ||
    definitions.some(
      (other) =>
        other.id !== id &&
        overlap(id, other.id) &&
        keysInPlace(other.id, choices).some(({ keys, when }) => !when && sameKeys(keys, shortcut)),
    );
  return readSavedSetting("composer.returnKey") === "newline" || isElsewhere ? undefined : shortcut;
}

export const commands: readonly AppCommand[] = definitions.map((command) => {
  const shortcuts = () => {
    const choices = readBindings();
    return differentKeys(command.id, choices, usualKeys(command.id, command.shortcut, choices));
  };
  const own: Pick<AppCommand, "normalShortcut" | "shortcut" | "shortcuts"> = {
    get normalShortcut() {
      return command.shortcut;
    },
    get shortcut() {
      return shortcuts()[0];
    },
    get shortcuts() {
      return shortcuts();
    },
  };
  return Object.defineProperties({} as AppCommand, {
    ...Object.getOwnPropertyDescriptors(command),
    ...Object.getOwnPropertyDescriptors(own),
  });
});

export function allCommands(source = commandSource()) {
  return [...commands, ...folderCommands(source)];
}

export function commandById(id: string): AppCommand {
  const command = (isFolderCommand(id) ? allCommands() : commands).find(
    (candidate) => candidate.id === id,
  );
  if (!command) throw new Error(`No command ${id}`);
  return command;
}

/** The message box of the page that is shown. */
export function shownComposer() {
  const isNew = currentView(getHistory()).kind === "new";
  return composerOf(isNew ? newSessionKey : (currentConversation()?.session.id ?? ""));
}

export function shortcutContext(terminal?: boolean): Context {
  const view = currentView(getHistory());
  const newSession = view.kind === "new";
  const current = currentConversation();
  const id = newSession ? newSessionKey : currentConversationId();
  const box = id === null ? null : composerOf(id);
  const draft = !box
    ? undefined
    : newSession
      ? draftFor(newSessionKey, newMachine())
      : current && sessionDraft(current.source, current.session.id);
  return {
    ...windowContext(isMessageBox, terminal),
    usageOpen: view.kind === "usage",
    agentRunning: !!current && agentRunning(current.session),
    composerEmpty: !!box && layerVisible(box) && box.value === "" && !draft?.occupied,
    newSession,
  };
}

/** Runs a command when it is available. Returns whether it ran. */
export function runCommand(command: Command): boolean {
  if (!command.available()) return false;
  command.run();
  return true;
}

/**
  The commands that have the keys, in the order in which they are tried: first those somebody chose
  them for, the newest in front, then those that have them from the start.
*/
export function commandsWith(
  isMeant: (keys: string) => boolean,
  candidates: readonly AppCommand[] = allCommands(),
  context?: () => Context,
): AppCommand[] {
  const choices = readBindings();
  const places = Object.keys(choices);
  return candidates
    .flatMap((command) => {
      const usual = usualKeys(command.id, command.normalShortcut, choices);
      const found = keysInPlace(command.id, choices, usual).filter(({ keys, when }) => {
        if (!isMeant(keys)) return false;
        if (!context || !when) return true;
        const rule = readRule(when);
        return !!rule && applies(rule, context());
      });
      if (!found.length) return [];
      const chosen = found.map(({ place, isUsual }) => (isUsual ? -1 : places.indexOf(place)));
      return [{ command, chosen: Math.max(...chosen) }];
    })
    .toSorted((a, b) => b.chosen - a.chosen)
    .map(({ command }) => command);
}

/** The first command for the keys that can run now. If none can, the first of them. */
export function commandForKey(
  event: KeyEventLike,
  terminal?: boolean,
  canRun: (command: Command) => boolean = (command) => command.available(),
): Command | undefined {
  if (event.getModifierState?.("AltGraph")) return undefined;
  const candidates = Object.keys(readBindings()).some(isFolderCommand)
    ? [...commands, ...currentFolderCommands()]
    : commands;
  let context: Context | undefined;
  const current = () => (context ??= shortcutContext(terminal));
  const matching = (pressed: KeyEventLike) =>
    commandsWith((keys) => matchesShortcut(pressed, keys), candidates, current).filter(
      ({ id }) => terminal === undefined || acceptsFocus(id, terminal),
    );
  const unshifted = withoutShift(event);
  const exact = matching(event);
  const found = exact.length || !unshifted ? exact : matching(unshifted);
  const command = found.find(canRun) ?? found[0];
  return command?.press ? { ...command, run: () => command.press?.(event) } : command;
}

/** True when every word typed appears in the text, ignoring case. */
export function holdsWords(text: string, query: string): boolean {
  const haystack = text.toLowerCase();
  return query
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .every((word) => haystack.includes(word));
}

/** True when every word typed appears in the command's title or words, ignoring case. */
export function commandMatches(command: Command, query: string): boolean {
  return holdsWords([command.title, ...(command.words ?? [])].join(" "), query);
}

/** Puts the commands whose title holds every word typed first, whether or not it has spaces. */
export function titleMatchesFirst(matches: readonly Command[], query: string): Command[] {
  const rank = ({ title }: Command) => (holdsWords(title.replace(/\s+/g, ""), query) ? 0 : 1);
  return matches.toSorted((a, b) => rank(a) - rank(b));
}
