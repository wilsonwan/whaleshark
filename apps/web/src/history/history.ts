import { closeSidebarOver } from "../layout";
import type { ForgeView } from "../forge";
import type { ComingSoonFeature } from "../shell/coming-soon";
import { useSyncExternalStore } from "react";

export type View =
  | ForgeView
  | { kind: "settings" }
  | { kind: "usage" }
  | { kind: "coming-soon"; feature: ComingSoonFeature }
  | { kind: "webhooks"; machine: string; id?: string }
  | { kind: "schedules"; machine: string; id?: string }
  | { kind: "missions" }
  | { kind: "mission"; machine: string; id: string }
  | {
      kind: "new";
      /** Whether the session is asked for an automation. */
      automation?: true;
    }
  | {
      kind: "start";
      /** Whether every step shows, also one that had nothing to do at the first look. */
      all?: true;
    }
  | { kind: "session"; id: string }
  | {
      kind: "project";
      /** The id of its entry, or of the project on one computer. */
      id: string;
    };

export type ProjectView = Extract<View, { kind: "project" }>;

export interface ViewHistory {
  views: readonly View[];
  /** The view shown. */
  index: number;
}

export const historyLimit = 50;

const newView: View = { kind: "new" };

export function sameView(a: View, b: View) {
  if (a.kind === "settings") return b.kind === "settings";
  if (a.kind === "usage") return b.kind === "usage";
  if (a.kind === "missions") return b.kind === "missions";
  if (a.kind === "mission") return b.kind === "mission" && a.machine === b.machine && a.id === b.id;
  if (a.kind === "start") return b.kind === "start";
  if (a.kind === "coming-soon") return b.kind === "coming-soon" && a.feature === b.feature;
  if (a.kind === "forge")
    return (
      b.kind === "forge" &&
      a.machine === b.machine &&
      a.project === b.project &&
      a.tab === b.tab &&
      a.item === b.item &&
      a.job === b.job &&
      a.repository === b.repository &&
      a.all === b.all &&
      a.origin?.session === b.origin?.session &&
      a.origin?.url === b.origin?.url
    );
  if (a.kind === "webhooks")
    return b.kind === "webhooks" && a.machine === b.machine && a.id === b.id;
  if (a.kind === "schedules")
    return b.kind === "schedules" && a.machine === b.machine && a.id === b.id;
  if (a.kind === "project") return b.kind === "project" && a.id === b.id;
  if (a.kind === "session") return b.kind === "session" && a.id === b.id;
  return b.kind === "new" && !a.automation === !b.automation;
}

export const initialHistory: ViewHistory = { views: [newView], index: 0 };

export function currentView(history: ViewHistory): View {
  return history.views[history.index]!;
}

/** The view a person sees behind what is open. Getting started lies over the view before it. */
export function seenView({ views, index }: ViewHistory, behindSettings = false): View {
  return (
    views
      .slice(0, index + 1)
      .findLast((view) => view.kind !== "start" && !(behindSettings && view.kind === "settings")) ??
    newView
  );
}

/** The workspace whose computer Settings applies to and which a reload can restore. */
export function workingView(history: ViewHistory): View {
  return seenView(history, true);
}

/** Shows a view. The views ahead are dropped, and the oldest past the limit. */
export function withView(history: ViewHistory, view: View): ViewHistory {
  if (sameView(currentView(history), view)) return history;
  const views = [...history.views.slice(0, history.index + 1), view].slice(-historyLimit);
  return { views, index: views.length - 1 };
}

export function withBack(history: ViewHistory): ViewHistory {
  return history.index > 0 ? { ...history, index: history.index - 1 } : history;
}

function withForward(history: ViewHistory): ViewHistory {
  return history.index < history.views.length - 1
    ? { ...history, index: history.index + 1 }
    : history;
}

/**
  Drops the views of sessions that no longer exist. The view shown becomes the New session view
  when its session is gone. Neighbouring views left the same are merged into one.
*/
export function withoutMissing(
  history: ViewHistory,
  exists: (id: string) => boolean,
  keep: (view: ForgeView | ProjectView) => boolean = () => true,
) {
  const valid = (view: View) =>
    view.kind === "forge" || view.kind === "project"
      ? keep(view)
      : view.kind !== "session" || exists(view.id);
  if (history.views.every(valid)) return history;
  const views: View[] = [];
  let index = 0;
  history.views.forEach((view, position) => {
    const current = position === history.index;
    const kept = valid(view) ? view : current ? newView : null;
    if (kept && !(views.length > 0 && sameView(views.at(-1)!, kept))) views.push(kept);
    if (current) index = views.length - 1;
  });
  return { views, index };
}

/** Shows the view that Getting started lies over, and leaves no way back to Getting started. */
export function withoutStart(history: ViewHistory): ViewHistory {
  const others = (views: readonly View[]) => views.filter((view) => view.kind !== "start");
  const views = others(history.views);
  if (views.length === history.views.length) return history;
  const index = others(history.views.slice(0, history.index + 1)).length - 1;
  return index < 0 ? { views: [newView, ...views], index: 0 } : { views, index };
}

let visit = 0;
export const viewVisit = () => visit;
let history: ViewHistory = initialHistory;
const listeners = new Set<() => void>();

type LeaveGuard = (proceed: () => void) => void;
const guards = new Set<LeaveGuard>();

export function blockViewChange(ask: LeaveGuard) {
  const guard: LeaveGuard = (proceed) => ask(proceed);
  guards.add(guard);
  return () => {
    guards.delete(guard);
  };
}

function publish(
  change: (history: ViewHistory) => ViewHistory,
  shown?: () => void,
  approved: LeaveGuard[] = [],
) {
  const next = change(history);
  if (next === history) return shown?.();
  if (!sameView(currentView(history), currentView(next))) {
    const guard = Array.from(guards).findLast((ask) => !approved.includes(ask));
    if (guard) {
      const before = visit;
      return guard(() => {
        if (visit !== before || !guards.has(guard)) return;
        publish(change, shown, [...approved, guard]);
      });
    }
  }
  if (currentView(history) !== currentView(next)) visit++;
  history = next;
  shown?.();
  for (const listener of listeners) listener();
}

export function getHistory(): ViewHistory {
  return history;
}

export function subscribeHistory(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useHistory(): ViewHistory {
  return useSyncExternalStore(subscribeHistory, getHistory, getHistory);
}

function show(change: (history: ViewHistory) => ViewHistory, shown?: () => void) {
  publish(change, () => {
    closeSidebarOver();
    shown?.();
  });
}

export function showView(view: View, shown?: () => void) {
  show((current) => withView(current, view), shown);
}

/** Shows a view that belongs to another one, so that Back leads to that one from wherever it was opened. */
export function showViewIn(place: View, view: View, shown?: () => void) {
  show(
    (current) =>
      sameView(currentView(current), view) ? current : withView(withView(current, place), view),
    shown,
  );
}

export function replaceView(view: View) {
  publish((current) => {
    const views = current.views.slice();
    views[current.index] = view;
    return { ...current, views };
  });
}

export function canGoBack() {
  return history.index > 0;
}

export function canGoForward() {
  return history.index < history.views.length - 1;
}

export function goBack() {
  publish(withBack);
}

export function goForward() {
  publish(withForward);
}

export function dropMissingViews(
  exists: (id: string) => boolean,
  keep?: (view: ForgeView | ProjectView) => boolean,
) {
  publish((current) => withoutMissing(current, exists, keep));
}

export function closeStart() {
  publish(withoutStart);
}

export function resetHistory() {
  publish(() => initialHistory);
}
