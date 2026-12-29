import { commandSource, listedSession, openedSession } from "./current";
import type { Session } from "./model";
import { openSession } from "./open";
import { listFamilies } from "./subagents";

interface ListedRows {
  /** From top to bottom as drawn, without those set in below another one. */
  ids: () => readonly string[];
  open: (session: Session, onShown: () => void) => void;
}

let rows: ListedRows | null = null;
let held: readonly string[] | null = null;

/** The returned function withdraws them. */
export function provideListedRows(next: ListedRows) {
  rows = next;
  return () => {
    if (rows === next) rows = null;
  };
}

const listed = () => rows?.ids() ?? [];

export const placedRows = () => held ?? listed();

export function holdOrder() {
  held ??= listed();
}

export function letOrderGo() {
  held = null;
}

/** Counted from 1. */
export function rowAt(place: number) {
  const id = placedRows()[place - 1];
  return id !== undefined && listed().includes(id) ? id : undefined;
}

export const hasListedRows = () => listed().length > 0;

export function rowBeside(step: 1 | -1) {
  const order = placedRows();
  const shown = new Set(listed());
  const opened = openedSession()?.session.id;
  const above = opened
    ? (listFamilies(commandSource()?.getState()?.sessions).paths.get(opened)?.parents ?? [])
    : [];
  const from = [opened, ...above.map(({ id }) => id)]
    .map((id) => (id === undefined ? -1 : order.indexOf(id)))
    .find((index) => index >= 0);
  const start = from ?? (step === 1 ? -1 : order.length);
  for (let turn = 1; turn <= order.length; turn++) {
    const id = order[(start + step * turn + order.length * 2) % order.length]!;
    if (shown.has(id)) return id;
  }
  return undefined;
}

/** Nothing happens when it is open already or gone. */
export function openListed(id: string, onShown: () => void) {
  const source = commandSource();
  const target = listedSession(id);
  if (!source || !target || openedSession()?.session.id === id) return;
  if (rows) rows.open(target.session, onShown);
  else openSession(source, target.session, onShown);
}
