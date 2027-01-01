import {
  currentView,
  getHistory,
  goBack,
  canGoBack,
  replaceView,
  showView,
  subscribeHistory,
  type View,
} from "../history";
import { closeSidebarOver } from "../layout";
import { layerVisible } from "../ui/dialog-open";
import { noteReturnedFocus } from "../ui/returned-focus";
import type { CleanupTarget } from "../worktrees/cleanup";
import type { FirstTalk } from "../first-talk";
import type { SessionSource } from "../sessions";
import { useSyncExternalStore } from "react";

/*
  At most one is open. Each remembers the element that had focus before it opened, so focus goes
  back there when it closes, even when the palette hands over to settings.
*/

export type SettingsPage =
  | "general"
  | "shortcuts"
  | "notifications"
  | "connections"
  | "hub"
  | "hub-notices"
  | "hub-computers"
  | "hub-guests"
  | "hub-tailscale"
  | "hub-privacy"
  | "windows"
  | "agent-tools"
  | "projects"
  | "worktrees"
  | "commits"
  | "about"
  | "licence"
  | "licences"
  | "speech"
  | "dictation"
  | "read-aloud"
  | "conversation"
  | "sessions"
  | "browser"
  | "word-list"
  | "mcp"
  | "agents"
  | "diagnostics";

/**
  Where the Add project dialog was opened from. After Getting started and the page of a computer that
  was added, it returns there.
*/
export type AddProjectFrom = "projects" | "elsewhere" | "start" | "ready";

export interface Overlays {
  cli?: { source: SessionSource; folder: string | undefined };
  cleanup: CleanupTarget | null;
  addMachine?: string;
  addPath?: string;
  /** Whether the Add project dialog opens on making a folder. */
  addNewFolder?: true;
  addOpening?: number;
  revealSource?: SessionSource;
  palette: boolean;
  fileMode: boolean;
  lastSettings: SettingsPage | null;
  settings: SettingsPage | null;
  settingsParents?: readonly SettingsPage[] | undefined;
  /**
    A single setting the page brings into view, focuses and highlights. `at` tells repeated finds
    apart; `because` is a line the page shows to say why it was opened.
  */
  setting?: { name: string; at: number; because?: string };
  wordList?: { machine: string; project: string | null; route: string | undefined };
  /** Where the Add project dialog was opened from, or null when it is closed. */
  addProject: AddProjectFrom | null;
  /** The computer that was added and is ready now, or null when its page is closed. */
  ready: string | null;
  /** What a first dictation or voice conversation still needs, or null when it is not asked for. */
  firstTalk: FirstTalk | null;
  /** A project the Projects page brings into view once it lists it. */
  reveal: string | null;
  /**
    True when the settings window opens again because the Add project dialog it opened closed:
    focus then goes back to the page's Add project button.
  */
  focusAddProject: boolean;
}

const closed: Overlays = {
  cleanup: null,
  palette: false,
  fileMode: false,
  lastSettings: null,
  settings: null,
  addProject: null,
  ready: null,
  firstTalk: null,
  reveal: null,
  focusAddProject: false,
};
let opening = 0;
let finds = 0;
let current: Overlays = closed;
let returnFocus: HTMLElement | null = null;
/**
  Where focus goes when the palette closes, in place of where it was before it opened. It holds
  for that one close only: opening a layer again clears it.
*/
let focusNext: (() => HTMLElement | null) | null = null;
const listeners = new Set<() => void>();

function publish(next: Overlays) {
  const lastSettings = next.settings ?? current.lastSettings;
  current = {
    ...next,
    lastSettings,
    settingsParents: next.settings ? next.settingsParents : current.settingsParents,
    wordList: next.settings ? next.wordList : current.wordList,
    settings: inSettings() ? lastSettings : null,
  };
  for (const listener of listeners) listener();
}

function focused(): HTMLElement | null {
  const active = globalThis.document?.activeElement;
  return active instanceof HTMLElement && active !== document.body ? active : null;
}

export function getOverlays(): Overlays {
  return current;
}

export function subscribeOverlays(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useOverlays(): Overlays {
  return useSyncExternalStore(subscribeOverlays, getOverlays, getOverlays);
}

export function overlayOpen() {
  return (
    !!current.cli ||
    current.cleanup !== null ||
    current.palette ||
    current.addProject !== null ||
    current.ready !== null ||
    current.firstTalk !== null
  );
}

export function openFirstTalk(firstTalk: FirstTalk) {
  if (!overlayOpen()) {
    returnFocus = focused();
    focusNext = null;
  }
  publish({ ...closed, firstTalk });
}

export function closeFirstTalk() {
  if (current.firstTalk) publish(closed);
}

export function openCli(source: SessionSource, folder?: string) {
  if (!overlayOpen()) {
    returnFocus = focused();
    focusNext = null;
  }
  publish({ ...closed, cli: { source, folder } });
}

export function closeCli() {
  if (current.cli) publish(closed);
}

export function openCleanup(target: CleanupTarget) {
  if (!overlayOpen()) {
    returnFocus = focused();
    focusNext = null;
  }
  publish({ ...closed, cleanup: target });
}

export function closeCleanup() {
  if (current.cleanup) publish(closed);
}

export function focusWhenUncovered(element: HTMLElement) {
  if (overlayOpen()) returnFocus = element;
  else if (!document.querySelector('[role="dialog"]')) element.focus();
}

export function paletteInvoker() {
  return current.palette ? returnFocus : focused();
}

/** Where the focus goes when a dialog closes: to what had it before, else where it goes by itself. */
export const focusBackTo = (invoker: HTMLElement | null) => (invoker?.isConnected ? invoker : true);

export function openPalette() {
  if (overlayOpen()) return;
  returnFocus = focused();
  focusNext = null;
  publish({ ...closed, palette: true });
}

export function openFilePalette() {
  if (!current.palette) openPalette();
  if (current.palette) publish({ ...current, fileMode: true });
}

/** Closes the palette. With `focus`, focus goes where it points, not back where it was. */
export function closePalette({ focus }: { focus?: () => HTMLElement | null } = {}) {
  if (!current.palette) return;
  if (focus) focusNext = focus;
  publish({ ...current, palette: false });
}

let settingsInvoker: HTMLElement | null = null;
let leftSettings: { invoker: HTMLElement; view: View } | null = null;
/** A page that opened by itself, and the page that Settings returns to the next time. */
let passing: {
  page: SettingsPage;
  before: Pick<Overlays, "lastSettings" | "settingsParents" | "wordList">;
} | null = null;
const inSettings = () => currentView(getHistory()).kind === "settings";
const requests = new WeakMap<View, Overlays>();

subscribeHistory(() => {
  const view = currentView(getHistory());
  if (view.kind === "settings" && !current.settings) {
    const request = requests.get(view);
    requests.delete(view);
    publish(
      request ?? {
        ...closed,
        settings: current.lastSettings ?? "general",
        wordList: current.wordList,
        settingsParents: current.settingsParents,
      },
    );
  } else if (view.kind !== "settings" && current.settings) {
    if (passing && current.settings === passing.page)
      current = { ...current, settings: null, ...passing.before };
    passing = null;
    publish(closed);
  }
});

function visitSettings(next: Overlays) {
  focusNext = () => null;
  if (inSettings()) {
    publish(next);
    closeSidebarOver();
    return;
  }
  settingsInvoker = overlayOpen() ? returnFocus : focused();
  const view: View = { kind: "settings" };
  requests.set(view, next);
  showView(view);
}

/** Without a target, returns to the last page in this window. */
export function openSettings(page?: SettingsPage, setting?: string, because?: string) {
  visitSettings({
    ...closed,
    settings: page ?? current.lastSettings ?? "general",
    ...(!page && { wordList: current.wordList, settingsParents: current.settingsParents }),
    ...(setting !== undefined && {
      setting: { name: setting, at: ++finds, ...(because !== undefined && { because }) },
    }),
  });
}

/** Opens a page that the person did not choose, so Settings does not return to it. */
export function openSettingsOnce(page: SettingsPage) {
  const { lastSettings, settingsParents, wordList } = current;
  const before = passing?.before ?? { lastSettings, settingsParents, wordList };
  openSettings(page);
  passing = { page, before };
}

export function openWordList(machine: string, project: string | null, route: string | undefined) {
  visitSettings({
    ...(current.settings === "word-list" ? current : closed),
    settings: "word-list",
    wordList: { machine, project, route },
  });
}

export function showSettingsPage(page: SettingsPage, parent?: "speech" | "about" | "dictation") {
  if (current.settings === null) return;
  if (parent)
    publish({
      ...closed,
      settings: page,
      settingsParents: [...(current.settingsParents ?? []), parent],
    });
  else if (current.settings !== page || current.settingsParents)
    publish({ ...closed, settings: page });
}

export function backToSettings(page: SettingsPage, row: string) {
  const parents = current.settingsParents?.slice(0, -1);
  publish({
    ...closed,
    settings: page,
    setting: { name: row, at: ++finds },
    ...(parents?.length && { settingsParents: parents }),
  });
}

export function closeSettings() {
  if (!inSettings()) return;
  if (canGoBack()) goBack();
  else replaceView({ kind: "new" });
  if (inSettings() || !settingsInvoker) return;
  leftSettings = { invoker: settingsInvoker, view: currentView(getHistory()) };
  if (settingsInvoker.isConnected && layerVisible(settingsInvoker)) {
    noteReturnedFocus(settingsInvoker);
    settingsInvoker.focus();
  }
}

/** Once after the settings closed: what had the focus before them, while no other view was opened. */
export function takeSettingsInvoker() {
  const left = leftSettings;
  leftSettings = null;
  return left?.view === currentView(getHistory()) ? left.invoker : null;
}

/**
  Opens the Add project dialog in place of any other layer. Opened from the Projects page, it
  shows that page again when it closes.
*/
export function openAddProject(
  from: AddProjectFrom = "elsewhere",
  machine?: string,
  { newFolder = false, path }: { newFolder?: boolean; path?: string } = {},
) {
  if (current.addProject !== null && !path) return;
  if (!overlayOpen()) {
    returnFocus = focused();
    focusNext = null;
  }
  publish({
    ...closed,
    addProject: from,
    addMachine: machine,
    addPath: path,
    ...(newFolder && { addNewFolder: true as const }),
    addOpening: ++opening,
  });
}

export function closeAddProject() {
  if (current.addProject === null) return;
  const { addProject, addMachine } = current;
  if (addProject === "projects")
    visitSettings({ ...closed, settings: "projects", focusAddProject: true, addMachine });
  else publish({ ...closed, ready: addProject === "ready" ? (addMachine ?? null) : null });
}

/** Shows that a computer is ready, in place of any other layer. */
export function openComputerReady(machine: string) {
  if (!overlayOpen()) {
    returnFocus = focused();
    focusNext = null;
  }
  publish({ ...closed, ready: machine });
}

export function closeComputerReady() {
  if (current.ready !== null) publish(closed);
}

/** Opens the Projects page of the settings and brings the project's row into view. */
export function openProjectSettings(id: string, source: SessionSource) {
  visitSettings({ ...closed, settings: "projects", reveal: id, revealSource: source });
}

export function revealed() {
  if (current.reveal !== null) publish({ ...current, reveal: null, revealSource: undefined });
}

/**
  Where focus goes when a layer closes: the element focused before it opened, while it is
  still in the document. None while another layer takes over.
*/
export function focusAfterClose(): HTMLElement | boolean {
  if (overlayOpen()) return false;
  if (focusNext) return focusNext() ?? false;
  return returnFocus?.isConnected ? returnFocus : true;
}

export function resetOverlays() {
  current = closed;
  settingsInvoker = null;
  leftSettings = null;
  returnFocus = null;
  focusNext = null;
  publish(closed);
}

/** Closes what is open and puts the focus where it points, not back where it was. */
export function closeOverlaysTo(focus: () => HTMLElement | null) {
  focusNext = focus;
  publish(closed);
}
