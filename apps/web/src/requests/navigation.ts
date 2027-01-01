import { readSavedSetting } from "../saved-settings";
import { arrangedFolders } from "../folder-pins";
import { currentView, getHistory, type View } from "../history/history";
import { closeSidebarOver, uncoverChat } from "../layout";
import { commandSource } from "../sessions/current";
import {
  arrangeList,
  coordinatorOf,
  families,
  missionsOf,
  openMission,
  ownerOf,
  projectKey,
  isCoordinatorChat,
  joinProjects,
  arrange,
  sectionOf,
  sessionPins,
  listFamilies,
  treeLines,
  ready,
  actionState,
  type ConnectionStatus,
  type SessionSource,
  type SourceState,
  type Session,
  openSession,
  ownSessions,
} from "../sessions";
import { focusOnceShown } from "../ui/focus-once-shown";
import { cardOfAsk, cardOfRequest, focusedCard, openCardsOf, wantCard } from "./wanted-card";

function liveSessions(
  state: SourceState,
  connection: ConnectionStatus,
  sessions: readonly Session[],
) {
  const live = new Set(
    state.machines
      .filter((machine) => machine.active && ready(machine.connection))
      .map((machine) => machine.id),
  );
  return sessions.filter((row) =>
    state.machines.length ? live.has(row.machine) : ready(connection),
  );
}

const connectedSessions = (state: SourceState, connection: ConnectionStatus) =>
  liveSessions(state, connection, ownSessions(state.sessions));

/** Where a session of a project that is not archived is answered. Undefined for every other one. */
function projectOf(source: SessionSource, session: Session, tree: ReturnType<typeof families>) {
  const owner = ownerOf(session, tree);
  if (owner?.kind !== "mission" || session.archivedAt !== null) return;
  const { machine } = owner.session;
  const row = missionsOf(source, machine)?.snapshot().rows.get(owner.id);
  return row?.data.archivedAt === null ? { machine, id: owner.id } : undefined;
}

/** The sessions that wait for the person: their own ones and those of projects. */
export function waitingSessions(
  source: SessionSource,
  state = source.getState(),
  connection = source.getConnection(),
): readonly Session[] {
  if (!state) return [];
  const waiting = liveSessions(state, connection, state.sessions).filter(
    (row) => row.state === "needs-you",
  );
  if (!waiting.length) return waiting;
  const tree = families(state.sessions);
  return waiting.filter((row) => !ownerOf(row, tree) || projectOf(source, row, tree));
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

/** The place of a card in the chat of a project. */
interface CardTarget {
  machine: string;
  id: string;
  /** The key of the card, or null for what the coordinator asks above the message box. */
  card: string | null;
}

interface Waiting {
  at: number;
  id: string;
  session?: Session;
  /** Undefined when it is answered on the page of the session. */
  place?: CardTarget | undefined;
}

/** All that waits, what waits longest first, with the asks of the project that is on the page. */
function allWaiting(source: SessionSource, view: View): Waiting[] {
  const state = source.getState();
  const tree = families(state?.sessions);
  const placeOf = (session: Session): CardTarget | undefined => {
    const project = projectOf(source, session, tree);
    const chat = project && coordinatorOf(source, { kind: "mission", ...project });
    if (!project || !chat || !tree.directory.has(chat)) return;
    const card = session.id === chat ? null : cardOfRequest(session.id, session.request!.id);
    return { ...project, card };
  };
  const waiting = waitingSessions(source).map((session): Waiting => ({
    at: session.request?.at ?? 0,
    id: session.id,
    session,
    place: placeOf(session),
  }));
  if (view.kind === "mission") {
    const { machine, id } = view;
    const store = missionsOf(source, machine);
    const detail = store?.known(id);
    if (detail?.mission.archivedAt === null && store!.snapshot().connection !== undefined)
      for (const ask of detail.asks)
        waiting.push({
          at: ask.at,
          id: ask.id,
          place: { machine, id, card: cardOfAsk(ask.id) },
        });
  }
  return waiting.sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : 1));
}

/** Of `only`, the ids of sessions, or of all that waits when it is missing. */
function nextRequest(only?: readonly string[]) {
  const source = commandSource();
  if (!source) return;
  const view = currentView(getHistory());
  const waiting = allWaiting(source, view);
  const isLive = ({ id, session }: Waiting) =>
    (!only || only.includes(id)) && (!session || !!liveTarget(source, session));
  let current = -1;
  if (view.kind === "session") {
    current = waiting.findIndex(({ session }) => session?.id === view.id);
  } else if (view.kind === "mission") {
    const project = projectKey(view);
    const focused = focusedCard();
    const open = openCardsOf(project);
    const chat = coordinatorOf(source, view);
    const own = chat === undefined ? null : ownRequestCard(chat);
    const isHere = ({ place }: Waiting) => !!place && projectKey(place) === project;
    current = waiting.findIndex(
      (row) =>
        isHere(row) &&
        (row.place!.card === null
          ? !!own?.contains(document.activeElement)
          : row.place!.card === focused),
    );
    const first = waiting.find(
      (row) =>
        isHere(row) && (row.place!.card === null || open.includes(row.place!.card)) && isLive(row),
    );
    if (current < 0 && first) return { source, ...first };
  }
  const start = current >= 0 && isLive(waiting[current]!) ? current + 1 : 0;
  for (let offset = 0; offset < waiting.length; offset++) {
    const index = (start + offset) % waiting.length;
    if (index === current && view.kind === "session") continue;
    const next = waiting[index]!;
    if (isLive(next)) return { source, ...next };
  }
}

export function hasNextRequest() {
  return !!nextRequest();
}

let led: CardTarget | null = null;

/** Shows the chat of a project, and what waits there has the focus as a whole. */
export function showCard(place: CardTarget) {
  led = place;
  const show = () => {
    closeSidebarOver();
    uncoverChat();
    const { card } = place;
    if (card !== null) return wantCard({ project: projectKey(place), card });
    const isOnPage = () => {
      const view = currentView(getHistory());
      return led === place && view.kind === "mission" && projectKey(view) === projectKey(place);
    };
    const source = commandSource();
    const chat = source && coordinatorOf(source, { kind: "mission", ...place });
    if (chat)
      requestAnimationFrame(() =>
        focusOnceShown(() => ownRequestCard(chat) ?? undefined, isOnPage, undefined, {
          focusVisible: true,
        }),
      );
  };
  const view = currentView(getHistory());
  if (view.kind === "mission" && projectKey(view) === projectKey(place)) show();
  else openMission(place.machine, place.id, show);
}

/**
 * Goes to what waits next. Returns the id of the session whose page it opened, null when it led to
 * the chat of a project, and undefined when nothing waits. With `only`, it leads to one of these
 * sessions.
 */
export function openNextRequest(only?: readonly string[]): string | null | undefined {
  const next = nextRequest(only);
  if (!next) return;
  if (next.place) {
    showCard(next.place);
    return null;
  }
  const target = liveTarget(next.source, next.session!);
  if (!target) return;
  openSession(target.owner, target.session);
  const view = currentView(getHistory());
  return view.kind === "session" && view.id === target.session.id ? view.id : undefined;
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
    if (view.kind === "session") requestCard(view.id)?.focus({ focusVisible: true });
    else if (view.kind === "mission" && led && projectKey(view) === projectKey(led)) showCard(led);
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
  const pins = sessionPins(state, readSavedSetting("sidebar.sessionPinOrder"));
  const rows = [...all.sessions, ...all["needs-you"]].sort(
    pins.compare(readSavedSetting("sidebar.sort")),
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
    orderedPins: pins.ordered,
    folderRanks: arrangedFolders(
      state,
      connection,
      readSavedSetting("sidebar.pinnedFolders"),
      readSavedSetting("sidebar.folderOrderMode"),
      readSavedSetting("sidebar.folderOrder"),
    ).ranks,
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
