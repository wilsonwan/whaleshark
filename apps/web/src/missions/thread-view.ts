import { isRecord, keptOnDevice, oneOf, yesNo } from "./kept";
import { groupNames, type GroupKey } from "./thread-groups";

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

const kept = keptOnDevice("whaleshark.project-threads", (stored): Kept => {
  const { view, open } = isRecord(stored) ? stored : {};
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
});

const closedAtFirst: ReadonlySet<GroupKey> = new Set(["resolved", "archived"]);

/** How the person looks at the threads of every project, kept on this device. */
export function useThreadView() {
  const { view, open } = kept.use();
  const isOpen = (group: GroupKey) => open[group] ?? !closedAtFirst.has(group);
  return {
    view,
    change: (next: Partial<ThreadView>) => kept.keep({ view: { ...kept.read().view, ...next } }),
    isOpen,
    fold: (group: GroupKey) =>
      kept.keep({ open: { ...kept.read().open, [group]: !isOpen(group) } }),
  };
}
