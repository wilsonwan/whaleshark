import {
  Bot,
  FileDiff,
  Folder,
  GitBranch,
  GitPullRequest,
  Globe,
  MessagesSquare,
  Smartphone,
  type LucideIcon,
} from "lucide-react";
import { useSyncExternalStore } from "react";

export const toolTabs = [
  "changes",
  "git",
  "pull-request",
  "files",
  "browser",
  "device",
  "subagents",
  "side-chat",
] as const;
export type ToolTab = (typeof toolTabs)[number];

export const toolTabLabels: Record<ToolTab, string> = {
  changes: "Changes",
  git: "Git",
  "pull-request": "PRs",
  files: "Files",
  browser: "Browser",
  device: "Device",
  subagents: "Subagents",
  "side-chat": "Side chat",
};

export const toolTabIcons: Record<ToolTab, LucideIcon> = {
  changes: FileDiff,
  git: GitBranch,
  "pull-request": GitPullRequest,
  files: Folder,
  browser: Globe,
  device: Smartphone,
  subagents: Bot,
  "side-chat": MessagesSquare,
};

export const toolTabKeys: Record<ToolTab, string> = {
  changes: "C",
  git: "G",
  "pull-request": "P",
  files: "F",
  browser: "B",
  device: "D",
  subagents: "S",
  "side-chat": "A",
};

/** The tab a letter key opens, matched without regard to case. */
export function tabForKey(key: string): ToolTab | undefined {
  return toolTabs.find((tab) => toolTabKeys[tab] === key.toUpperCase());
}

export interface TabArrangement {
  /** The open tabs, in the order shown. */
  open: readonly ToolTab[];
  /** The one of them that was shown last. */
  selected?: ToolTab;
  /** The pane's width for this session, in pixels, once it was resized while the session was shown. */
  width?: number;
}

const storageKey = "whaleshark.toolTabs";
/** The most sessions whose arrangement is kept; the least recently changed go first. */
export const keptArrangements = 200;
const defaultArrangement: TabArrangement = Object.freeze({ open: [] });
const listeners = new Set<() => void>();
let memory: Record<string, TabArrangement> | null = null;

export function isToolTab(value: unknown): value is ToolTab {
  return typeof value === "string" && (toolTabs as readonly string[]).includes(value);
}

function parse(text: string | null): Record<string, TabArrangement> {
  if (text === null) return {};
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return {};
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return {};
  const result: Record<string, TabArrangement> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value !== "object" || value === null) continue;
    const { tabs, selected, width } = value as Record<string, unknown>;
    const open = Array.isArray(tabs) ? [...new Set(tabs.filter(isToolTab))] : [];
    result[key] = {
      open,
      ...(isToolTab(selected) && open.includes(selected) && { selected }),
      ...(typeof width === "number" && Number.isFinite(width) && width > 0 && { width }),
    };
  }
  return result;
}

function all(): Record<string, TabArrangement> {
  if (memory) return memory;
  let text: string | null = null;
  try {
    text = localStorage.getItem(storageKey);
  } catch {
    text = null;
  }
  memory = parse(text);
  return memory;
}

function stored(arrangements: Record<string, TabArrangement>) {
  return JSON.stringify(
    Object.fromEntries(
      Object.entries(arrangements).map(([key, { open, ...rest }]) => [
        key,
        { tabs: open, ...rest },
      ]),
    ),
  );
}

function save(next: Record<string, TabArrangement>) {
  const keys = Object.keys(next);
  const kept =
    keys.length > keptArrangements
      ? Object.fromEntries(keys.slice(-keptArrangements).map((key) => [key, next[key]!]))
      : next;
  memory = kept;
  try {
    localStorage.setItem(storageKey, stored(kept));
  } catch {
    memory = kept;
  }
  for (const listener of listeners) listener();
}

export function arrangementFor(session: string): TabArrangement {
  return all()[session] ?? defaultArrangement;
}

function change(session: string, update: (current: TabArrangement) => TabArrangement) {
  const { [session]: current = defaultArrangement, ...rest } = all();
  save({ ...rest, [session]: update(current) });
}

export function closeToolTab(session: string, tab: ToolTab) {
  change(session, ({ selected, ...current }) => ({
    ...current,
    open: current.open.filter((t) => t !== tab),
    ...(selected !== undefined && selected !== tab && { selected }),
  }));
}

/** Opens a tab, unless it is open, and makes it the selected one. */
export function openToolTab(session: string, tab: ToolTab) {
  const { open, selected } = arrangementFor(session);
  if (selected === tab && open.includes(tab)) return;
  change(session, (current) => ({
    ...current,
    open: open.includes(tab) ? open : [...open, tab],
    selected: tab,
  }));
}

/** Moves a tab to the place of another, shifting the tabs between them. */
export function moveToolTab(session: string, tab: ToolTab, to: ToolTab) {
  change(session, (current) => {
    const open = current.open.filter((t) => t !== tab);
    const index = open.indexOf(to);
    if (index === -1 || !current.open.includes(tab)) return current;
    const before = current.open.indexOf(tab) > current.open.indexOf(to);
    open.splice(before ? index : index + 1, 0, tab);
    return { ...current, open };
  });
}

export function setToolsWidthFor(session: string, width: number) {
  change(session, (current) => ({ ...current, width: Math.round(width) }));
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useArrangement(session: string): TabArrangement {
  return useSyncExternalStore(
    subscribe,
    () => arrangementFor(session),
    () => arrangementFor(session),
  );
}

/** Forgets what was read, so that the next read comes from storage. */
export function resetToolTabs() {
  memory = null;
  for (const listener of listeners) listener();
}
