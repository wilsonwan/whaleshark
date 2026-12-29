import { useLayoutEffect, useSyncExternalStore } from "react";
import { closeSidebarOver, getLayout, projectOverlay, setProjectAtSide, useLayout } from "./layout";

export const projectPanesKey = "whaleshark.project-panes";
export const projectPaneShareKey = "whaleshark.project-pane-share";
/** The most projects whose pane is kept. Those changed longest ago go first. */
export const keptProjectPanes = 200;

/** How a person arranged the pane of one project. */
export interface ProjectPaneChoice {
  open: boolean;
  tab: string;
  /** The tabs that were opened by hand. */
  added: readonly string[];
  /** The open thread. Without one the pane shows the list. */
  thread?: string | undefined;
  /** The groups of threads that the person folded, by their keys. */
  folded: readonly string[];
}

const threadsTab = "threads";
const rulesTab = "rules";
const filesTab = "context";
const initial: ProjectPaneChoice = Object.freeze({
  open: true,
  tab: threadsTab,
  added: [],
  folded: [],
});
const initialShare = 0.4;

type Entries = Record<string, unknown>;

const isRecord = (value: unknown): value is Entries =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function storedAt(key: string): unknown {
  try {
    return JSON.parse(localStorage.getItem(key) ?? "null");
  } catch {
    return null;
  }
}

function storedEntries(): Entries {
  const value = storedAt(projectPanesKey);
  return isRecord(value) ? value : {};
}

function storedShare(): number {
  const share = storedAt(projectPaneShareKey);
  return typeof share === "number" && share > 0 && share < 1 ? share : initialShare;
}

const namesIn = (value: unknown, initial: readonly string[]) =>
  Array.isArray(value) ? value.filter((name): name is string => typeof name === "string") : initial;

function choiceIn(entry: unknown): ProjectPaneChoice {
  const { open, tab, added, folded, thread } = isRecord(entry) ? entry : {};
  return {
    open: typeof open === "boolean" ? open : initial.open,
    tab: typeof tab === "string" ? tab : initial.tab,
    added: namesIn(added, initial.added),
    folded: namesIn(folded, initial.folded),
    ...(typeof thread === "string" && { thread }),
  };
}

/** What this window shows. It does not follow what another window stores. */
const known = new Map<string, ProjectPaneChoice>();
let knownShare: number | null = null;
/** What storage did not take yet. */
const unsaved = new Map<string, Partial<ProjectPaneChoice>>();
/** The groups of threads that are open only until this window is loaded again. */
const opened = new Map<string, readonly string[]>();
/** The project whose pane stands in the place of its chat, and whether the window has no room for both. */
let covered: { project: string; narrow: boolean } | null = null;
const listeners = new Set<() => void>();

function announce() {
  for (const listener of listeners) listener();
}

/** Calls back after each change to the pane of a project, but not to the window. */
export function subscribeProjectPanes(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The pane of a project. One that was closed when the app ended no longer has its thread. */
export function projectPaneOf(project: string): ProjectPaneChoice {
  const kept = known.get(project);
  if (kept) return kept;
  const { thread, ...choice } = choiceIn(storedEntries()[project]);
  const isForgotten = thread !== undefined && !choice.open;
  if (isForgotten) unsaved.set(project, { ...unsaved.get(project), thread: undefined });
  const read = isForgotten || thread === undefined ? choice : { ...choice, thread };
  known.set(project, read);
  return read;
}

function save() {
  const entries = storedEntries();
  for (const [project, change] of unsaved) {
    const before = entries[project];
    delete entries[project];
    entries[project] = { ...(isRecord(before) && before), ...change };
  }
  const kept = Object.entries(entries).slice(-keptProjectPanes);
  try {
    localStorage.setItem(projectPanesKey, JSON.stringify(Object.fromEntries(kept)));
    unsaved.clear();
  } catch {
    return;
  }
}

export function changeProjectPane(project: string, change: Partial<ProjectPaneChoice>) {
  known.set(project, { ...projectPaneOf(project), ...change });
  const waiting = unsaved.get(project);
  unsaved.delete(project);
  unsaved.set(project, { ...waiting, ...change });
  save();
  announce();
}

const noGroups: readonly string[] = [];
const openedIn = (project: string) => opened.get(project) ?? noGroups;

const toggled = (names: readonly string[], name: string) =>
  names.includes(name) ? names.filter((one) => one !== name) : [...names, name];

/** Folds a group of threads that is open at first, or opens it again. It is stored. */
export const toggleFolded = (project: string, group: string) =>
  changeProjectPane(project, { folded: toggled(projectPaneOf(project).folded, group) });

/** Opens a group of threads that is folded at first, or folds it again. It is not stored. */
export function toggleOpened(project: string, group: string) {
  opened.set(project, toggled(openedIn(project), group));
  announce();
}

/** The groups that the person folded in a project, and those that are open until a restart. */
export const projectFolds = (project: string) => ({
  folded: projectPaneOf(project).folded,
  opened: openedIn(project),
});

/** The same as `projectFolds`, for something that is drawn. */
export function useProjectFolds(project: string): ReturnType<typeof projectFolds> {
  const readFolded = () => projectFolds(project).folded;
  const readOpened = () => projectFolds(project).opened;
  return {
    folded: useSyncExternalStore(subscribeProjectPanes, readFolded, readFolded),
    opened: useSyncExternalStore(subscribeProjectPanes, readOpened, readOpened),
  };
}

/** What the pane of every project takes of the room that it has with the chat, between 0 and 1. */
export const projectPaneShare = () => (knownShare ??= storedShare());

/** Changes the share of the pane. It is stored unless `persist` is false, as while it is dragged. */
export function changeProjectPaneShare(share: number, persist = true) {
  knownShare = share;
  announce();
  if (!persist) return;
  try {
    localStorage.setItem(projectPaneShareKey, JSON.stringify(share));
  } catch {
    return;
  }
}

const isNarrow = () => projectOverlay(getLayout().window);

/** Shows the pane of a project in the place of its chat, for this visit. */
export function coverChat(project: string) {
  covered = { project, narrow: isNarrow() };
  announce();
}

function uncover() {
  if (covered === null) return;
  covered = null;
  announce();
}

const wayListeners = new Set<() => void>();

/**
 * Calls back whenever something leads to the chat, the threads or the rules of the project on the
 * page, also when nothing of the page has to change for that.
 */
export function subscribeWayToProject(listener: () => void) {
  wayListeners.add(listener);
  return () => {
    wayListeners.delete(listener);
  };
}

function lead() {
  for (const listener of wayListeners) listener();
}

/** Leads to the chat of a project, also when its pane stands in the place of it. */
export function uncoverChat() {
  lead();
  uncover();
}

const covers = (project: string) => covered?.project === project && covered.narrow === isNarrow();

/** Whether the pane of a project stands in the place of its chat. */
export const coversChat = covers;

const isOpen = (project: string) => (isNarrow() ? covers(project) : projectPaneOf(project).open);

/** Whether the threads of the project on the page are on the screen. */
export const areThreadsShown = (project: string) =>
  isOpen(project) && projectPaneOf(project).tab === threadsTab;

function showTab(project: string, wanted: string, added?: readonly string[]) {
  lead();
  const { open, tab } = projectPaneOf(project);
  if (!open || tab !== wanted)
    changeProjectPane(project, { open: true, tab: wanted, ...(added && { added }) });
  if (isNarrow()) coverChat(project);
}

/** Puts the threads of a project on the screen, in a narrow window in the place of its chat. */
export const showThreads = (project: string) => showTab(project, threadsTab);

/** The same for its files. */
export const showFiles = (project: string) => showTab(project, filesTab);

/** The same for the rules of a project, in a tab that stays until it is closed. */
export const showRules = (project: string) =>
  showTab(project, rulesTab, [...new Set([...projectPaneOf(project).added, rulesTab])]);

function close(project: string) {
  if (!isNarrow()) changeProjectPane(project, { open: false });
  uncover();
}

let atSide: string | null = null;

/** The project that is on the page, or null. */
export const projectOnPage = () => atSide;

/** Opens or closes the pane of the project on the page. */
export function toggleProjectPane() {
  if (atSide === null) return;
  if (isOpen(atSide)) return close(atSide);
  if (!isNarrow()) return changeProjectPane(atSide, { open: true });
  closeSidebarOver();
  coverChat(atSide);
}

const none = () => null;

/**
  The pane of a project, or null without one. `onPage` says that the project itself is on the page,
  and not Settings over it.
*/
export function useProjectPane(project: string | null, onPage: boolean) {
  const narrow = projectOverlay(useLayout().window);
  const shown = onPage ? project : null;
  useLayoutEffect(() => {
    atSide = shown;
    setProjectAtSide(
      shown === null ? null : { isOpen: () => isOpen(shown), close: () => close(shown) },
    );
    return () => {
      atSide = null;
      setProjectAtSide(null);
    };
  }, [shown]);
  useLayoutEffect(
    () => () => {
      if (covered?.project === project && covered.narrow === narrow) uncover();
    },
    [project, narrow],
  );
  const read = project === null ? none : () => projectPaneOf(project);
  const choice = useSyncExternalStore(subscribeProjectPanes, read, read);
  const share = useSyncExternalStore(subscribeProjectPanes, projectPaneShare, projectPaneShare);
  const isCovering = useSyncExternalStore(
    subscribeProjectPanes,
    () => project !== null && covers(project),
    () => false,
  );
  return choice && { ...choice, share, covers: isCovering };
}

/** For tests: forgets what this window shows, as when it is opened again. */
export function resetProjectPanes() {
  known.clear();
  knownShare = null;
  unsaved.clear();
  opened.clear();
  covered = null;
  announce();
}
