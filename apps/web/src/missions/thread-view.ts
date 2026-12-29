import { useSyncExternalStore } from "react";
import { groupNames, type GroupKey } from "./thread-groups";

const storageKey = "whaleshark.project-threads";

export const groupings = [
  { value: "state", label: "State" },
  { value: "date", label: "Date" },
  { value: "none", label: "None" },
] as const;
export const sorts = [
  { value: "created", label: "Date created" },
  { value: "active", label: "Last activity" },
] as const;

export interface ThreadView {
  group: (typeof groupings)[number]["value"];
  sort: (typeof sorts)[number]["value"];
  /** Whether the resolved threads are shown, and the archived ones. */
  resolved: boolean;
  archived: boolean;
}

export const defaultView: ThreadView = {
  group: "state",
  sort: "created",
  resolved: true,
  archived: true,
};

export const isDefaultView = (view: ThreadView) =>
  (Object.keys(defaultView) as (keyof ThreadView)[]).every((key) => view[key] === defaultView[key]);

type Folds = Partial<Record<GroupKey, boolean>>;
interface Kept {
  view: ThreadView;
  /** The groups that the person folded or unfolded, with whether they are open. */
  open: Folds;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

const oneOf = <Value>(options: readonly { value: Value }[], value: unknown, initial: Value) =>
  options.find((option) => option.value === value)?.value ?? initial;

const yesNo = (value: unknown, initial: boolean) => (typeof value === "boolean" ? value : initial);

function parsed(text: string | null): Kept {
  let value: unknown;
  try {
    value = JSON.parse(text ?? "null");
  } catch {
    value = null;
  }
  const { view, open } = isRecord(value) ? value : {};
  const { group, sort, resolved, archived } = isRecord(view) ? view : {};
  const folds: Folds = {};
  for (const key of Object.keys(groupNames) as GroupKey[]) {
    const isOpen = isRecord(open) ? open[key] : undefined;
    if (typeof isOpen === "boolean") folds[key] = isOpen;
  }
  return {
    view: {
      group: oneOf(groupings, group, defaultView.group),
      sort: oneOf(sorts, sort, defaultView.sort),
      resolved: yesNo(resolved, defaultView.resolved),
      archived: yesNo(archived, defaultView.archived),
    },
    open: folds,
  };
}

const listeners = new Set<() => void>();
/** What storage did not take, for as long as the window is open. */
let unsaved: string | undefined;
let last: { text: string | null; kept: Kept } | undefined;

function storedText() {
  if (unsaved !== undefined) return unsaved;
  try {
    return localStorage.getItem(storageKey);
  } catch {
    return null;
  }
}

function read(): Kept {
  const text = storedText();
  if (last?.text !== text || !last) last = { text, kept: parsed(text) };
  return last.kept;
}

function announce() {
  for (const listener of listeners) listener();
}

function keep(next: Partial<Kept>) {
  const text = JSON.stringify({ ...read(), ...next });
  try {
    localStorage.setItem(storageKey, text);
    unsaved = undefined;
  } catch {
    unsaved = text;
  }
  announce();
}

function changedElsewhere({ key }: StorageEvent) {
  if (key === null || key === storageKey) announce();
}

function subscribe(listener: () => void) {
  if (!listeners.size) window.addEventListener("storage", changedElsewhere);
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (!listeners.size) window.removeEventListener("storage", changedElsewhere);
  };
}

const closedAtFirst: ReadonlySet<GroupKey> = new Set(["resolved", "archived"]);

/** How the person looks at the threads of every project, kept on this device. */
export function useThreadView() {
  const { view, open } = useSyncExternalStore(subscribe, read, read);
  const isOpen = (group: GroupKey) => open[group] ?? !closedAtFirst.has(group);
  return {
    view,
    change: (next: Partial<ThreadView>) => keep({ view: { ...read().view, ...next } }),
    isOpen,
    fold: (group: GroupKey) => keep({ open: { ...read().open, [group]: !isOpen(group) } }),
  };
}
