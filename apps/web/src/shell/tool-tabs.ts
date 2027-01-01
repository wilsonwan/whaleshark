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

interface ClosedTab {
  tab: OpenTab;
  /** Its index among the open tabs when it was closed. */
  place: number;
}

interface SideTabs {
  ids: Record<string, string>;
  last: "side-chat" | `side-chat:${string}`;
  blank: boolean;
}

export interface TabArrangement {
  side?: SideTabs;
  /** The open tabs, in the order shown. */
  open: readonly OpenTab[];
  /** The one of them that was shown last. */
  selected?: OpenTab;
  /** The tabs that were closed and not opened again, the last closed one at the end. */
  closed?: readonly ClosedTab[];
  /** The pane's width for this session, in pixels, once it was resized while the session was shown. */
  width?: number;
}

const storageKey = "whaleshark.toolTabs";
/** The most sessions whose arrangement is kept; the least recently changed go first. */
export const keptArrangements = 200;
const defaultArrangement: TabArrangement = Object.freeze({ open: [] });
const listeners = new Set<() => void>();
let memory: Record<string, TabArrangement> | null = null;

export type OpenTab = ToolTab | `side-chat:${string}`;
export function isToolTab(value: unknown): value is OpenTab {
  return (
    typeof value === "string" &&
    ((toolTabs as readonly string[]).includes(value) || value.startsWith("side-chat:"))
  );
}

const without = (closed: readonly ClosedTab[] = [], tab: OpenTab) =>
  closed.filter((one) => one.tab !== tab);

const withClosed = (closed: readonly ClosedTab[]) => (closed.length > 0 ? { closed } : {});

function readClosed(value: unknown, open: readonly OpenTab[]) {
  let closed: readonly ClosedTab[] = [];
  for (const entry of Array.isArray(value) ? value : []) {
    const { tab, place } = (entry ?? {}) as Record<string, unknown>;
    if (!isToolTab(tab) || open.includes(tab)) continue;
    if (typeof place !== "number" || !Number.isInteger(place) || place < 0) continue;
    closed = [...without(closed, tab), { tab, place }];
  }
  return withClosed(closed);
}

function readSide(value: unknown): SideTabs | undefined {
  if (!value || typeof value !== "object") return;
  const { ids, last, blank } = value as Record<string, unknown>;
  if (!ids || typeof ids !== "object" || typeof blank !== "boolean") return;
  if (!isToolTab(last) || (last !== "side-chat" && !last.startsWith("side-chat:"))) return;
  const chats: Record<string, string> = {};
  for (const [tab, id] of Object.entries(ids as Record<string, unknown>)) {
    if (typeof id === "string" && (tab === "side-chat" || tab.startsWith("side-chat:")))
      chats[tab] = id;
  }
  if (chats[last]) return { ids: chats, last: last as SideTabs["last"], blank };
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
    const { tabs, selected, width, closed, side } = value as Record<string, unknown>;
    const open = Array.isArray(tabs) ? [...new Set(tabs.filter(isToolTab))] : [];
    const chats = readSide(side);
    result[key] = {
      open,
      ...(chats && { side: chats }),
      ...(isToolTab(selected) && open.includes(selected) && { selected }),
      ...(typeof width === "number" && Number.isFinite(width) && width > 0 && { width }),
      ...readClosed(closed, open),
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

export function rememberToolChat(
  session: string,
  tab: SideTabs["last"],
  id: string,
  blank: boolean,
) {
  const { side } = arrangementFor(session);
  if (side?.ids[tab] === id && side.last === tab && side.blank === blank) return;
  change(session, (current) => ({
    ...current,
    side: { ids: { ...side?.ids, [tab]: id }, last: tab, blank },
  }));
}

export function closeToolTab(session: string, tab: OpenTab) {
  change(session, ({ selected, closed = [], ...current }) => {
    const place = current.open.indexOf(tab);
    return {
      ...current,
      open: current.open.filter((t) => t !== tab),
      ...(selected !== undefined && selected !== tab && { selected }),
      ...withClosed(place === -1 ? closed : [...without(closed, tab), { tab, place }]),
    };
  });
}

/** Opens a closed tab where it was, or at the end of a shorter row, and makes it the selected one. */
export function reopenToolTab(session: string, tab: OpenTab) {
  change(session, ({ closed = [], ...current }) => {
    const place = closed.find((one) => one.tab === tab)?.place ?? current.open.length;
    const open = current.open.filter((t) => t !== tab);
    open.splice(place, 0, tab);
    return { ...current, open, selected: tab, ...withClosed(without(closed, tab)) };
  });
}

/** Opens a tab, unless it is open, and makes it the selected one. */
export function openToolTab(session: string, tab: OpenTab) {
  const { open, selected } = arrangementFor(session);
  if (selected === tab && open.includes(tab)) return;
  change(session, ({ closed, ...current }) => ({
    ...current,
    open: open.includes(tab) ? open : [...open, tab],
    selected: tab,
    ...withClosed(without(closed, tab)),
  }));
}

/** Moves a tab to the place of another, shifting the tabs between them. */
export function moveToolTab(session: string, tab: OpenTab, to: OpenTab) {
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
