import { projectWork } from "./work";
import { currentView, getHistory, showView } from "../history/history";
import type { SessionSource, SourceMachine, SourceState } from "../sessions/data";
import type { Project } from "../sessions/model";
import type {
  ForgePullRequestSummary,
  ForgeIssueSummary,
  ForgeRunSummary,
} from "@whaleshark/protocol";

export const tabs = { pullRequests: "Pull requests", issues: "Issues", runs: "Runs" };
export type Tab = keyof typeof tabs;
export type Row = ForgePullRequestSummary | ForgeIssueSummary | ForgeRunSummary;
export type ForgeView = {
  kind: "forge";
  project: string;
  machine: string;
  tab: Tab;
  item?: string;
  job?: string;
  repository?: string;
  origin?: { session: string; url: string | null };
  redirected?: boolean;
};
export type Fields = Record<string, string>;
export const rowId = (row: Row) => ("id" in row ? row.id : String(row.number));
export function eligible(state?: SourceState) {
  return state?.projects.filter((p) => !state.filter || p.machine === state.filter) ?? [];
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
  let lastSession: string | undefined;
  let lastForge: string | undefined;
  return {
    projectMemory(id: string, current?: () => boolean) {
      let memory = projects.get(id);
      if (!memory || memory.current?.() === false) {
        memory = { filters: {}, work: projectWork(), current };
        projects.set(id, memory);
      }
      return memory;
    },
    record() {
      const view = currentView(getHistory());
      if (view.kind === "session")
        lastSession = directory.getState()?.sessions.find((s) => s.id === view.id)?.project;
      if (view.kind === "forge" && view.project) lastForge = view.project;
    },
    prune(valid: (id: string) => boolean) {
      for (const id of projects.keys()) if (!valid(id)) projects.delete(id);
      if (lastSession && !valid(lastSession)) lastSession = undefined;
      if (lastForge && !valid(lastForge)) lastForge = undefined;
    },
    open(tab: Tab = "pullRequests") {
      const active = currentView(getHistory());
      if (active.kind === "forge" && active.project) {
        showView(listFor(active, tab));
        return;
      }
      const options = eligible(directory.getState());
      const project =
        options.find((p) => p.id === lastSession) ??
        options.find((p) => p.id === lastForge) ??
        options[0];
      showView(project ? listView(project, tab) : { kind: "forge", project: "", machine: "", tab });
    },
  };
}
export type ForgeNavigation = ReturnType<typeof createForgeNavigation>;
let navigation: ForgeNavigation | null = null;
export function setForgeNavigation(next: ForgeNavigation | null) {
  navigation = next;
}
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
let writes: WriteActions | undefined;
export const writeActions = () => writes;
export function registerWrites(next: WriteActions) {
  writes = next;
  return () => {
    if (writes === next) writes = undefined;
  };
}
export interface Actions {
  refresh: () => void;
  search?: () => HTMLElement | null;
  external?: () => void;
  start?: () => void;
}
let actions: Actions | undefined;
export function registerActions(next: Actions) {
  actions = next;
  return () => {
    if (actions === next) actions = undefined;
  };
}
export const forgeActions = () => actions;
export const forgeFocus = () => document.querySelector<HTMLElement>("[data-forge] [data-focus]");

export const anchors = new WeakMap<ForgeView, { id: string; pages: number }>();
export function listFor({ machine, project, tab }: ForgeView, selected = tab): ForgeView {
  return { kind: "forge", machine, project, tab: selected };
}
export function repositoryKey({ owner, name }: { owner: string; name: string }) {
  return (owner + "/" + name).toLowerCase();
}
