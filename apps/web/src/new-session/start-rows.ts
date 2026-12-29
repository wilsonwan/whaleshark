import { useSyncExternalStore } from "react";
import type { Chip, SavedMessage } from "../composer";
import type { SessionSource, StartRequest } from "../sessions";
import type { WorktreeChoice } from "./memory";

export type Stage =
  | { state: "starting" }
  | { state: "started"; session: string }
  | { state: "refused"; session: string; reason: string }
  | { state: "failed"; reason: string; again?: StartRequest }
  | { state: "unsure" }
  | { state: "unsent" };

/** A message that left the box of New session, and what became of it. */
export interface StartRow {
  /** The computer whose New session box it was written in. */
  origin: string;
  /** When it was kept there, which tells it from the others of that computer. */
  at: number;
  /** As it was written. The copy saved on the device lacks its keys. */
  message: SavedMessage;
  chips?: readonly Chip[];
  choice?: WorktreeChoice;
  /** Where it starts. Absent for a message that this window did not send. */
  source?: SessionSource;
  computer?: string;
  inWorktree?: boolean;
  stage: Stage;
  /** Whether the message is nowhere but here, so that it can be put back. */
  holds: boolean;
  /** How often it got a result, each of which is read out once. */
  results: number;
}

export type RowPlace = Pick<StartRow, "origin" | "at">;

export const rowId = ({ origin, at }: RowPlace) => JSON.stringify([origin, at]);

const mostStarted = 5;

let rows: readonly StartRow[] = [];
let unseen: ReadonlySet<string> = new Set();
let pages = 0;
const listeners = new Set<() => void>();

const isRow = (place: RowPlace) => (row: StartRow) =>
  row.origin === place.origin && row.at === place.at;

const needsPerson = ({ stage, holds }: StartRow) =>
  holds && stage.state !== "starting" && stage.state !== "unsent";

function publish(next: readonly StartRow[]) {
  const started = next.filter(({ stage }) => stage.state === "started");
  const old = pages ? started.sort((a, b) => b.at - a.at).slice(mostStarted) : started;
  rows = next.filter((row) => !old.includes(row));
  unseen = new Set([...unseen].filter((id) => rows.some((row) => rowId(row) === id)));
  for (const listener of listeners) listener();
}

export const startRows = () => rows;

export const startRow = (place: RowPlace) => rows.find(isRow(place));

export function putRow(row: StartRow) {
  publish([...rows.filter((other) => !isRow(row)(other)), row]);
}

export function dropRow(place: RowPlace) {
  if (startRow(place)) publish(rows.filter((row) => !isRow(place)(row)));
}

/** Gives a row its result, unless the person let go of it. */
export function settleRow(place: RowPlace, change: Pick<StartRow, "stage" | "holds">) {
  const row = startRow(place);
  if (!row) return;
  const next = { ...row, ...change, results: row.results + 1 };
  if (!pages && needsPerson(next)) unseen = new Set([...unseen, rowId(row)]);
  putRow(next);
}

/**
 * New session is on the screen until the returned function is called. Drawing it again for another
 * computer does not count as leaving it.
 */
export function showRows() {
  pages++;
  unseen = new Set();
  publish(rows);
  return () => {
    pages--;
    queueMicrotask(() => {
      if (!pages) publish(rows);
    });
  };
}

/** Forgets what was sent from the box of a computer, or of all of them. */
export function forgetRows(origin?: string) {
  publish(origin === undefined ? [] : rows.filter((row) => row.origin !== origin));
}

export function subscribeRows(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** What went wrong with starts since New session was last on the screen, or null. */
export function unseenStarts() {
  if (!unseen.size) return null;
  const failed = rows.every((row) => !unseen.has(rowId(row)) || row.stage.state === "failed");
  return `${unseen.size} ${failed ? "not started" : "to check"}`;
}

export const useUnseenStarts = () =>
  useSyncExternalStore(subscribeRows, unseenStarts, unseenStarts);
