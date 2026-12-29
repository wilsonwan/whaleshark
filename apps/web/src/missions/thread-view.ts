import { projectFolds, toggleFolded, toggleOpened, useProjectFolds } from "../layout";
import { isRecord, keptOnDevice, oneOf, yesNo } from "./kept";
import type { GroupKey } from "./thread-groups";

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

type Folds = ReturnType<typeof projectFolds>;
const isOpenIn = ({ folded, opened }: Folds, group: GroupKey) =>
  closedAtFirst.has(group) ? opened.includes(group) : !folded.includes(group);

/** Whether a group of threads is open in a project now, by the key of the project. */
export const isGroupOpen = (project: string, group: GroupKey) =>
  isOpenIn(projectFolds(project), group);

/** How the person looks at the threads of every project, kept on this device. */
export const useThreadView = () => ({
  view: kept.use().view,
  change: (next: Partial<ThreadView>) => kept.keep({ view: { ...readThreadView(), ...next } }),
});

/** Which groups of threads are open in one project, by its key. */
export function useThreadFolds(project: string) {
  const folds = useProjectFolds(project);
  return {
    isOpen: (group: GroupKey) => isOpenIn(folds, group),
    toggle: (group: GroupKey) =>
      (closedAtFirst.has(group) ? toggleOpened : toggleFolded)(project, group),
  };
}
