import { readSavedSetting } from "../saved-settings";
import { folderOrder } from "../folder-pins";
import { currentView, getHistory } from "../history/history";
import { commandSource } from "../sessions/current";
import {
  arrangeList,
  isCoordinatorChat,
  joinProjects,
  arrange,
  sectionOf,
  sessionOrder,
  listFamilies,
  treeLines,
  ready,
  actionState,
  type ConnectionStatus,
  type SessionSource,
  type SourceState,
  orders,
  type Session,
  openSession,
  ownSessions,
} from "../sessions";

function connectedSessions(state: SourceState, connection: ConnectionStatus) {
  const live = new Set(
    state.machines
      .filter((machine) => machine.active && ready(machine.connection))
      .map((machine) => machine.id),
  );
  return ownSessions(state.sessions).filter((row) =>
    state.machines.length ? live.has(row.machine) : ready(connection),
  );
}

export function waitingSessions(state: SourceState | undefined, connection: ConnectionStatus) {
  if (!state) return [];
  return connectedSessions(state, connection).filter((row) => row.state === "needs-you");
}

// A connection can change between the latest merged frame and the user's action.
function liveSession(source: SessionSource, row: Session) {
  const owner = source.forMachine?.(row.machine) ?? source;
  const connection = owner.getConnection();
  if (!ready(connection)) return;
  const live = actionState(owner, connection)?.sessions.find((session) => session.id === row.id);
  if (live) return { owner, session: live };
}

function liveTarget(source: SessionSource, row: Session) {
  const target = liveSession(source, row);
  const live = target?.session;
  if (live?.request && live.request.id === row.request?.id && live.request.seq === row.request.seq)
    return target;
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

const cardsOf = (session: string) =>
  [...document.querySelectorAll<HTMLElement>("[data-request-card]")].filter(
    (card) => card.dataset.requestCard === session,
  );

/** The card of what a session asks that stands in its own conversation. */
export const ownRequestCard = (session: string) =>
  cardsOf(session).find(
    (card) => card.closest<HTMLElement>("[data-conversation]")?.dataset.conversation === session,
  ) ?? null;

/** The card of what a session asks. The one in its own conversation comes before the others. */
export const requestCard = (session: string) =>
  ownRequestCard(session) ?? cardsOf(session)[0] ?? null;

export function focusRequestAfterPalette() {
  // Base UI redirects a non-tabbable return target to its first tabbable child.
  // Focus the card ourselves after the dialog releases it so Enter can't approve.
  queueMicrotask(() => {
    const view = currentView(getHistory());
    if (view.kind === "session") requestCard(view.id)?.focus();
  });
  return null;
}

export function openAfterSend({ id, mission, machine }: Session) {
  const source = commandSource();
  const state = source?.getState();
  const view = currentView(getHistory());
  const here =
    (view.kind === "session" && view.id === id) ||
    (view.kind === "mission" &&
      view.machine === machine &&
      view.id === mission?.id &&
      isCoordinatorChat(id));
  if (!source || !state || !here) return;
  const now = Date.now();
  const connection = source.getConnection();
  const all = arrange(connectedSessions(state, connection), now);
  const rows = [...all.sessions, ...all["needs-you"]].sort(
    sessionOrder(readSavedSetting("sidebar.sort")),
  );
  const tree = listFamilies(state.sessions);
  const projects = new Map(
    joinProjects(state.projects).flatMap((group) =>
      group.projects.map((project) => [project.id, group.id] as const),
    ),
  );
  const { entries } = arrangeList(treeLines(rows, tree, new Set(tree.directory.keys()), id), tree, {
    grouping: readSavedSetting("sidebar.grouping"),
    needsYouFirst: readSavedSetting("sidebar.needsYouFirst"),
    folderRanks: folderOrder(state, connection, readSavedSetting("sidebar.pinnedFolders")).ranks,
    foldAfter: Infinity,
    now,
    openId: id,
    unfolded: new Set(),
    projectOf: (project) => projects.get(project) ?? project,
  });
  let unread: ReturnType<typeof liveSession>;
  for (const entry of entries) {
    if (entry.kind !== "row") continue;
    const row = entry.line.row;
    if (!row || row.id === id) continue;
    if (row.state === "needs-you") {
      const target = liveTarget(source, row);
      if (target) {
        openSession(target.owner, target.session);
        queueMicrotask(() => requestCard(target.session.id)?.focus());
        return;
      }
    } else if (!unread && row.state === "done" && row.unread) {
      const target = liveSession(source, row);
      if (
        target?.session.state === "done" &&
        target.session.unread &&
        sectionOf(target.session, now) === "sessions"
      )
        unread = target;
    }
  }
  if (unread) openSession(unread.owner, unread.session);
}
