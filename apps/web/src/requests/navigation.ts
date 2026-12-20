import { currentView, getHistory } from "../history/history";
import { commandSource } from "../sessions/current";
import {
  actionState,
  type ConnectionStatus,
  type SessionSource,
  type SourceState,
} from "../sessions/data";
import { ready } from "../sessions/merged-source";
import { orders, type Session } from "../sessions/model";
import { openSession } from "../sessions/open";
import { families } from "../sessions/subagents";

export function waitingSessions(state: SourceState | undefined, connection: ConnectionStatus) {
  if (!state) return [];
  const live = new Set(
    state.machines
      .filter((machine) => machine.active && ready(machine.connection))
      .map((machine) => machine.id),
  );
  const sessions = families(state.sessions).directory;
  return [...sessions.values()].filter(
    (row) =>
      row.state === "needs-you" &&
      (state.machines.length ? live.has(row.machine) : ready(connection)),
  );
}

// A connection can change between the latest merged frame and the user's action.
function liveTarget(source: SessionSource, row: Session) {
  const owner = source.forMachine?.(row.machine) ?? source;
  const connection = owner.getConnection();
  if (!ready(connection)) return;
  const live = actionState(owner, connection)?.sessions.find((session) => session.id === row.id);
  if (live?.request && live.request.id === row.request?.id && live.request.seq === row.request.seq)
    return { owner, session: live };
}

function nextRequest() {
  const source = commandSource();
  if (!source) return;
  const view = currentView(getHistory());
  const waiting = waitingSessions(source.getState(), source.getConnection()).sort(
    orders["needs-you"],
  );
  const current = waiting.findIndex((row) => view.kind === "session" && row.id === view.id);
  const start = current >= 0 && liveTarget(source, waiting[current]!) ? current + 1 : 0;
  for (let offset = 0; offset < waiting.length; offset++) {
    const index = (start + offset) % waiting.length;
    if (index === current) continue;
    const target = liveTarget(source, waiting[index]!);
    if (target) return target;
  }
}

export function hasNextRequest() {
  return !!nextRequest();
}

export function openNextRequest() {
  const target = nextRequest();
  if (!target) return;
  openSession(target.owner, target.session);
  const view = currentView(getHistory());
  if (view.kind === "session" && view.id === target.session.id) return view.id;
}

export function requestPanel() {
  return document.querySelector<HTMLElement>("[data-request-panel]");
}

export function focusRequestAfterPalette() {
  // Base UI redirects a non-tabbable return target to its first tabbable child.
  // Focus the panel ourselves after the dialog releases it so Enter can't approve.
  queueMicrotask(() => requestPanel()?.focus({ preventScroll: true }));
  return null;
}
