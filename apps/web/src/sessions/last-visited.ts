import { useSyncExternalStore } from "react";
import { currentView, getHistory, subscribeHistory } from "../history";
import { noteSession, openedSessions, recentSessions } from "../palette";
import { commandSource, openedSession } from "./current";
import { byLastActivity, type Session } from "./model";
import { ownSessions } from "./owner";

const most = 20;
/** In milliseconds. */
const listDelay = 150;

/** The last active first. */
export const visitableSessions = (sessions: readonly Session[] | undefined) =>
  byLastActivity(
    ownSessions(sessions).filter(({ archivedAt, parent }) => archivedAt === null && !parent),
  );

export function noteVisits() {
  let shown: string | undefined;
  const note = () => {
    const view = currentView(getHistory());
    const next = view.kind === "session" ? view.id : undefined;
    if (next !== undefined && next !== shown) noteSession(next);
    shown = next;
  };
  note();
  return subscribeHistory(note);
}

function lastVisits() {
  const listed = visitableSessions(commandSource()?.getState()?.sessions);
  const id = openedSession()?.session.id;
  const open = listed.filter((session) => session.id === id);
  const others = recentSessions(listed, openedSessions(), id, most - open.length);
  return { rows: [...open, ...others], open: open[0]?.id, last: others[0]?.id };
}

/** The session visited before the open one. */
export const lastVisit = () => lastVisits().last;

interface Pressed {
  ctrl: boolean;
  alt: boolean;
  shift: boolean;
  key: string | undefined;
}

export interface VisitChoice {
  rows: readonly Session[];
  /** The session that is open, which is the first row. */
  open: string | undefined;
  chosen: number;
  isShown: boolean;
  pressed: Pressed;
  onOpen: (id: string) => void;
}

let choice: VisitChoice | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();

function publish(next: VisitChoice | null) {
  clearTimeout(timer);
  choice = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

const shownChoice = () => (choice?.isShown ? choice : null);

export const useVisitChoice = () => useSyncExternalStore(subscribe, shownChoice, shownChoice);

/** Begins to choose among the last visits with the keys of this press, until they are let go. */
export function chooseVisit(pressed: Pressed, onOpen: (id: string) => void) {
  const { rows, open, last } = lastVisits();
  if (last === undefined) return;
  publish({ rows, open, chosen: open ? 1 : 0, isShown: false, pressed, onOpen });
  timer = setTimeout(() => {
    if (choice) publish({ ...choice, isShown: true });
  }, listDelay);
}

export function leaveVisits() {
  if (choice) publish(null);
}

export function markVisit(index: number) {
  if (choice && choice.chosen !== index) publish({ ...choice, chosen: index });
}

export function openVisit(index: number) {
  const row = choice?.rows[index];
  const onOpen = choice?.onOpen;
  leaveVisits();
  if (row) onOpen?.(row.id);
}

function stepOf({ pressed }: VisitChoice, event: KeyboardEvent, key: string | undefined) {
  switch (key) {
    case pressed.key:
      return event.shiftKey === pressed.shift ? 1 : -1;
    case "tab":
    case "arrowdown":
      return event.shiftKey && !pressed.shift ? -1 : 1;
    case "arrowup":
      return -1;
    default:
      return 0;
  }
}

/** Gets the name of the key as shortcuts have it. Returns whether it took the key. */
export function visitKeyDown(event: KeyboardEvent, key: string | undefined) {
  if (!choice) return false;
  const { pressed, rows, chosen, isShown } = choice;
  const isLetGo =
    (pressed.ctrl && !event.ctrlKey && event.key !== "Control") ||
    (pressed.alt && !event.altKey && event.key !== "Alt");
  if (isLetGo) {
    leaveVisits();
    return false;
  }
  event.preventDefault();
  event.stopImmediatePropagation();
  if (event.key === "Escape") {
    leaveVisits();
    return true;
  }
  const step = stepOf(choice, event, key);
  if (step === 0 || (event.repeat && !isShown)) return true;
  const next = (chosen + step + rows.length) % rows.length;
  publish({ ...choice, isShown: true, chosen: next });
  return true;
}

export function visitKeyUp({ key }: KeyboardEvent) {
  if (!choice) return;
  const { pressed, chosen } = choice;
  if ((pressed.ctrl && key === "Control") || (pressed.alt && key === "Alt")) openVisit(chosen);
}
