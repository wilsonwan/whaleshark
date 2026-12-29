import {
  currentView,
  getHistory,
  workingView,
  showView,
  subscribeHistory,
  type View,
} from "../history";
import type { SessionSource, SourceState } from "./data";
import { projectPaneOf } from "../layout";
import { showSessionPage } from "./open";
import { projectKey } from "./thread-session";
import { splitId } from "./whole-id";

export const openPlaceKey = "whaleshark.open-place";
/** After this long the person has begun something else, and the place no longer opens. */
export const returnLimitMs = 10_000;

const fieldsOf = {
  new: [],
  start: [],
  usage: [],
  "coming-soon": ["feature"],
  session: ["id"],
  project: ["id"],
  webhooks: ["machine"],
  schedules: ["machine"],
  missions: [],
  mission: ["machine", "id"],
  forge: ["machine", "project", "tab"],
} as const satisfies Record<Exclude<View["kind"], "settings">, readonly string[]>;

function readPlace(): View | undefined {
  try {
    const view = JSON.parse(sessionStorage.getItem(openPlaceKey) ?? "null") as Record<
      string,
      unknown
    > | null;
    if (typeof view?.kind !== "string" || !Object.hasOwn(fieldsOf, view.kind)) return undefined;
    const fields = fieldsOf[view.kind as keyof typeof fieldsOf];
    if (!fields.every((field) => typeof view[field] === "string")) return undefined;
    if (typeof view.thread !== "string") delete view.thread;
    return view as View;
  } catch {
    return undefined;
  }
}

/** A project whose pane is closed opens with the list of its threads. */
function withoutHiddenThread(view: View): View {
  if (view.kind !== "mission" || projectPaneOf(projectKey(view)).open) return view;
  return { kind: "mission", machine: view.machine, id: view.id };
}

function savePlace() {
  try {
    sessionStorage.setItem(openPlaceKey, JSON.stringify(workingView(getHistory())));
  } catch {
    return;
  }
}

function reachable(view: View, state: SourceState | undefined) {
  if (view.kind === "session") return state?.sessions.some(({ id }) => id === view.id);
  if (view.kind === "project")
    return state?.projects.some(({ id, sharedKey }) =>
      [id, `shared:${sharedKey}`].includes(view.id),
    );
  if (view.kind === "webhooks" || view.kind === "schedules" || view.kind === "mission")
    return state?.machines.some(({ id }) => id === view.machine);
  if (view.kind === "forge" && view.project)
    return state?.projects.some(({ id }) => id === view.project);
  return true;
}

/**
 * Opens the place that was open before the page was loaded again, as soon as the source has it.
 * The place is kept for as long as the window is there, so a new window starts without one.
 */
export function returnToOpenPlace(source: SessionSource): () => void {
  const place = currentView(getHistory()).kind === "new" ? readPlace() : undefined;
  const ends: (() => void)[] = [];
  const stop = () => {
    for (const end of ends.splice(0)) end();
  };
  const stopSaving = subscribeHistory(() => {
    stop();
    savePlace();
  });
  let requested = false;
  const open = () => {
    if (!place) return;
    const state = source.getState();
    if (!reachable(place, state)) {
      if (place.kind === "session" && !requested) {
        const machine = splitId(place.id)?.machine;
        if (source.forMachine && !state?.machines.some((row) => row.id === machine && row.active))
          return;
        requested = true;
        ends.push(source.showReference(place.id));
      }
      return;
    }
    if (place.kind === "session") showSessionPage(source, place.id);
    else showView(withoutHiddenThread(place));
  };
  if (place && place.kind !== "new") {
    const timer = setTimeout(stop, returnLimitMs);
    ends.push(() => clearTimeout(timer), source.subscribe(open));
    open();
  }
  return () => {
    stop();
    stopSaving();
  };
}
