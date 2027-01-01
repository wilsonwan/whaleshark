import { columnFocus } from "../ui/ListDetail";
import { hasPendingComments, projectWork } from "./work";
import { currentView, getHistory, goBack, showView } from "../history/history";
import type { SessionSource, SourceMachine, SourceState, Project } from "../sessions";
import type {
  ForgePullRequestSummary,
  ForgeIssueSummary,
  ForgeRunSummary,
} from "@whaleshark/protocol";

export const tabs = { pullRequests: "PRs", issues: "Issues", runs: "Runs" };
export type Tab = keyof typeof tabs;
export type Row = ForgePullRequestSummary | ForgeIssueSummary | ForgeRunSummary;
export type ForgeView = {
  kind: "forge";
  project: string;
  machine: string;
  tab: Tab;
  item?: string;
  job?: string;
  all?: "default" | "chosen";
  repository?: string;
  origin?: { session: string; url: string | null };
  answerUrl?: string;
  redirected?: boolean;
};
export type Fields = Record<string, string>;
export const rowId = (row: Row) => ("id" in row ? row.id : String(row.number));
export function eligible(state?: SourceState) {
  return (
    state?.projects.filter(
      (p) => !p.withoutFolder && (!state.filter || p.machine === state.filter),
    ) ?? []
  );
}
export function allView(tab: Tab, all: "default" | "chosen" = "chosen"): ForgeView {
  return { kind: "forge", project: "", machine: "", tab, all };
}
/** A project's name, followed by its connection's when another listed project has the same name. */
export function projectLabel(
  p: Project,
  listed: readonly Project[],
  machines: readonly SourceMachine[] = [],
) {
  if (!listed.some((other) => other !== p && other.name === p.name)) return p.name;
  return p.name + " · " + (machines.find((m) => m.id === p.machine)?.name ?? p.machine);
}
export function listView(p: Project, tab: Tab): ForgeView {
  return { kind: "forge", project: p.id, machine: p.machine, tab };
}
type ProjectMemory = {
  current?: () => boolean;
  work: ReturnType<typeof projectWork>;
  filters: Partial<Record<Tab, Fields>>;
};
export function createForgeNavigation(directory: SessionSource) {
  const projects = new Map<string, ProjectMemory>();
  let lastForge: string | undefined;
  let lastAll = false;
  return {
    projectMemory(id: string, current?: () => boolean) {
      let memory = projects.get(id);
      if (!memory || memory.current?.() === false) {
        memory = { filters: {}, work: projectWork(), current };
        projects.set(id, memory);
      }
      return memory;
    },
    beforeUnload(this: void, event: BeforeUnloadEvent) {
      for (const { work } of projects.values()) {
        if (Array.from(work.values()).some(hasPendingComments)) {
          event.preventDefault();
          return;
        }
      }
    },
    record() {
      const view = currentView(getHistory());
      if (view.kind !== "forge") return;
      if (view.all === "chosen") {
        lastAll = true;
        lastForge = undefined;
      } else if (view.project && !view.item) {
        lastAll = false;
        lastForge = view.project;
      }
    },
    prune(valid: (id: string) => boolean) {
      for (const id of projects.keys()) if (!valid(id)) projects.delete(id);
      if (lastForge && !valid(lastForge)) lastForge = undefined;
    },
    open(tab: Tab = "pullRequests") {
      const active = currentView(getHistory());
      if (active.kind === "forge" && (active.project || active.all)) {
        showView(listFor(active, tab));
        return;
      }
      const options = eligible(directory.getState());
      const picked = options.find((p) => p.id === lastForge);
      if (picked) return showView(listView(picked, tab));
      if (options.length > 1) return showView(allView(tab, lastAll ? "chosen" : "default"));
      showView(
        options[0] ? listView(options[0], tab) : { kind: "forge", project: "", machine: "", tab },
      );
    },
  };
}
export type ForgeNavigation = ReturnType<typeof createForgeNavigation>;
let navigation: ForgeNavigation | null = null;
export function setForgeNavigation(next: ForgeNavigation | null) {
  navigation = next;
}
export const forgeNavigation = () => navigation;
export function openForge(tab?: Tab) {
  navigation?.open(tab);
}

export interface WriteActions {
  newIssue?: () => void;
  review?: () => void;
  merge?: () => void;
  comment?: () => void;
  rerunFailed?: () => void;
}
const writes = new Set<WriteActions>();
/** What the list and the item offer now, together. */
export function writeActions(): WriteActions | undefined {
  if (!writes.size) return;
  const offered = [...writes].flatMap((each) => Object.entries(each).filter(([, run]) => run));
  return Object.fromEntries(offered);
}
export function registerWrites(next: WriteActions) {
  writes.add(next);
  return () => {
    writes.delete(next);
  };
}
export interface Actions {
  refresh: () => void;
  search?: () => HTMLElement | null;
  external?: () => void;
  start?: () => void;
}
const actions: { list?: Actions; item?: Actions } = {};
export function registerActions(side: "list" | "item", next: Actions) {
  actions[side] = next;
  return () => {
    if (actions[side] === next) delete actions[side];
  };
}
/**
  What the page offers now. With an item beside the list, both answer to the same keys: the list
  where the focus is in it, and otherwise the item, for all the item can do.
*/
export function forgeActions(): Actions | undefined {
  const { list, item } = actions;
  if (!list || !item) return item ?? list;
  const inList = !!document.activeElement?.closest('[data-column="list"]');
  const listSearch = list.search?.()?.closest("[hidden]") ? undefined : list.search;
  return {
    ...item,
    refresh: inList ? list.refresh : item.refresh,
    search: inList ? listSearch : (item.search ?? listSearch),
  };
}
export function forgeFocus() {
  const page = document.querySelector("[data-forge]");
  return page && (columnFocus(page) ?? null);
}

const opened = new Map<string, ForgeView>();
const listKey = ({ machine, project, tab, all }: ForgeView) =>
  all ? tab : [tab, machine, project].join("/");
export const sameItem = (a: ForgeView, b: ForgeView) =>
  a.item === b.item && a.project === b.project && a.machine === b.machine && a.tab === b.tab;

/** Remembers the item `view` shows as the last one opened from its list. */
export function rememberOpened(view: ForgeView) {
  opened.set(listKey(view), view);
}

/** The item to show beside a list that has none open: the last one opened from it, or its first. */
export function itemBeside(list: ForgeView, items: readonly ForgeView[]): ForgeView | undefined {
  const last = opened.get(listKey(list));
  return (last && items.find((item) => sameItem(item, last))) ?? items[0];
}

export const anchors = new WeakMap<ForgeView, { id: string; pages: number }>();
/**
  Shows the list `view` was opened from: the previous view when it is that list, as it was,
  otherwise the list of the item's own project.
*/
export function showListOf(view: ForgeView) {
  const list = listFor(view);
  const { views, index } = getHistory();
  const previous = views[index - 1];
  const fromList =
    previous?.kind === "forge" &&
    !previous.item &&
    !!previous.all === !!list.all &&
    previous.project === list.project &&
    previous.machine === list.machine;
  if (fromList) goBack();
  else showView(list);
}
export function listFor({ machine, project, tab, all }: ForgeView, selected = tab): ForgeView {
  if (all) return allView(selected, all);
  return { kind: "forge", machine, project, tab: selected };
}
export function repositoryKey({ owner, name }: { owner: string; name: string }) {
  return (owner + "/" + name).toLowerCase();
}
