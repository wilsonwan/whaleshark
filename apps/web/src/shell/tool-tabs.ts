import { useSyncExternalStore } from "react";

export const toolTabs = [
  "git",
  "changes",
  "pull-request",
  "details",
  "files",
  "browser",
  "subagents",
] as const;
export type ToolTab = (typeof toolTabs)[number];

export const toolTabLabels: Record<ToolTab, string> = {
  git: "Git",
  changes: "Changes",
  "pull-request": "Pull request",
  details: "Details",
  files: "Files",
  browser: "Browser",
  subagents: "Subagents",
};

export const toolTabKeys: Record<ToolTab, string> = {
  git: "G",
  changes: "C",
  "pull-request": "P",
  details: "D",
  files: "F",
  browser: "B",
  subagents: "S",
};

/** The tab a letter key opens, matched without regard to case. */
export function tabForKey(key: string): ToolTab | undefined {
  return toolTabs.find((tab) => toolTabKeys[tab] === key.toUpperCase());
}

export interface TabArrangement {
  /** The open tabs, in the order shown. */
  open: readonly ToolTab[];
  /** The pane's width for this session, in pixels, once it was resized while the session was shown. */
  width?: number;
}

const storageKey = "whaleshark.toolTabs";
/** The most sessions whose arrangement is kept; the least recently changed go first. */
export const keptArrangements = 200;
const defaultArrangement: TabArrangement = Object.freeze({ open: toolTabs });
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
    const { open, width } = value as { open?: unknown; width?: unknown };
    if (!Array.isArray(open)) continue;
    const tabs = [...new Set(open.filter(isToolTab))];
    result[key] = {
      open: tabs,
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

function save(next: Record<string, TabArrangement>) {
  const keys = Object.keys(next);
  const kept =
    keys.length > keptArrangements
      ? Object.fromEntries(keys.slice(-keptArrangements).map((key) => [key, next[key]!]))
      : next;
  memory = kept;
  try {
    localStorage.setItem(storageKey, JSON.stringify(kept));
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
  change(session, (current) => ({ ...current, open: current.open.filter((t) => t !== tab) }));
}

export function openToolTab(session: string, tab: ToolTab) {
  change(session, (current) =>
    current.open.includes(tab) ? current : { ...current, open: [...current.open, tab] },
  );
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
