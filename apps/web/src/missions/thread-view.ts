import { projectFolds, toggleFolded, toggleOpened, useProjectFolds } from "../layout";
import { isRecord, keptOnDevice, oneOf, yesNo } from "./kept";
import type { GroupFolds, GroupKey } from "./thread-groups";

export const groupings = [
  { value: "state", label: "State" },
  { value: "date", label: "Date" },
  { value: "none", label: "None" },
] as const;
export const sorts = [
  { value: "created", label: "Date created" },
  { value: "active", label: "Last activity" },
  { value: "name", label: "Name" },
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

const kept = keptOnDevice("whaleshark.project-threads", (stored): { view: ThreadView } => {
  const { view } = isRecord(stored) ? stored : {};
  const { group, sort, resolved, archived } = isRecord(view) ? view : {};
  return {
    view: {
      group: oneOf(groupings, group, defaultView.group),
      sort: oneOf(sorts, sort, defaultView.sort),
      resolved: yesNo(resolved, defaultView.resolved),
      archived: yesNo(archived, defaultView.archived),
    },
  };
});

const closedAtFirst: ReadonlySet<GroupKey> = new Set(["resolved", "archived"]);

export const readThreadView = () => kept.read().view;

const wholeName = (group: GroupKey) => `${group}: all rows`;

const foldsIn = ({ folded, opened }: ReturnType<typeof projectFolds>): GroupFolds => ({
  isOpen: (group) => (closedAtFirst.has(group) ? opened.includes(group) : !folded.includes(group)),
  isWhole: (group) => opened.includes(wholeName(group)),
});

/** What the person did with the groups of threads in a project until now, by its key. */
export const threadFolds = (project: string) => foldsIn(projectFolds(project));

/** How the person looks at the threads of every project, kept on this device. */
export const useThreadView = () => ({
  view: kept.use().view,
  change: (next: Partial<ThreadView>) => kept.keep({ view: { ...readThreadView(), ...next } }),
});

/** The same as `threadFolds`, for something that is drawn. */
export function useThreadFolds(project: string) {
  const folds = useProjectFolds(project);
  return {
    ...foldsIn(folds),
    toggle: (group: GroupKey) =>
      (closedAtFirst.has(group) ? toggleOpened : toggleFolded)(project, group),
    /** Until the app starts again. */
    toggleWhole: (group: GroupKey) => toggleOpened(project, wholeName(group)),
  };
}
