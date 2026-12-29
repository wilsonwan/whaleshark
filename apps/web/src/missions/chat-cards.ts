import type { MissionAsk } from "@whaleshark/protocol";
import { keepWords, sessionDraft } from "../composer";
import {
  cardOfAsk,
  cardOfRequest,
  fetchRequest,
  noteOpenCards,
  type RequestDetails,
  type RequestRecord,
} from "../requests";
import {
  families,
  type MissionDetail,
  missionsOf,
  ownerOf,
  projectKey,
  ready,
  type Session,
  sessionTitle,
  type SessionSource,
  splitId,
} from "../sessions";
import type { ChatThreads } from "./chat-threads";
import { changeKeptCards, keptCards, type KeptCard } from "./kept-cards";
import { waits, type WaitingSession } from "./use";

/** What waits, or waited, for the person, as far as its place in the chat of its project goes. */
export interface CardPlace {
  /** Stays the same from open to answered. */
  key: string;
  about: "request" | "ask";
  /** The thread that asks, by its id. Null when it is not a thread's. */
  thread: string | null;
  /** When it came up, in milliseconds since the epoch. */
  at: number;
  /** Whether it is shown also when its place is not on the page. */
  isOpen: boolean;
  /** For one that is not open: the last item of the chat that may give it its place, if known. */
  told?: number | undefined;
}

export type AnsweredQuestion = { id: string } & Extract<
  RequestRecord,
  { details: { kind: "question" } }
>;

/**
 * `away` is what the person put away, and `leaving` what no longer waits and leaves nothing, while
 * it fades.
 */
export type CardState = "open" | "away" | "answered" | "leaving";

interface CardFields {
  place: CardPlace;
  state: CardState;
}
export interface RequestCardFacts extends CardFields {
  about: "request";
  /** The session that asks, by its id, and its computer. */
  session: string;
  machine: string;
  id: string;
  seq: number;
  /** The session as it was when it last asked. Undefined for a question of an earlier run. */
  asking: WaitingSession | undefined;
  /** The title of the subagent that asks, or null when the thread itself does. */
  asker: string | null;
  /** The question with its answer, once it was read. */
  answered: AnsweredQuestion | undefined;
}
export interface AskCardFacts extends CardFields {
  about: "ask";
  ask: MissionAsk;
}
export type ChatCard = RequestCardFacts | AskCardFacts;

/** What asks for a folder. It stands above the message box and not among the messages. */
export type FolderCardFacts = AskCardFacts & {
  ask: { folder: NonNullable<MissionAsk["folder"]> };
};
export const isFolderCard = (card: ChatCard): card is FolderCardFacts =>
  card.about === "ask" && card.ask.folder !== undefined;

/** What waits in the chat of one project, and the answers to what waited there. */
export interface ChatCards {
  /** The same list, and the same card in it, for as long as nothing in it changed. */
  cards: () => readonly ChatCard[];
  /** The places of the cards among the messages, which change less often. */
  places: () => readonly CardPlace[];
  subscribe: (listener: () => void) => () => void;
  /** Puts a card away here, or brings it back. The one who asked hears nothing of it. */
  setAway: (key: string, isAway: boolean) => void;
  /** Keeps which item gave each open question its place, so that it stays there once answered. */
  remember: (placed: readonly { card: CardPlace; told: number | null }[]) => void;
  /** Reads the answer to a question from the conversation of its session, once. */
  readAnswer: (key: string) => void;
  /** What was read of a request, for as long as the app runs. */
  details: Map<string, RequestDetails>;
  /** What the person wrote for an ask and did not send. */
  wordsFor: (ask: string) => string;
  write: (ask: string, words: string) => void;
  /** Moves what was written for an ask into the message box of the chat. */
  moveWords: (ask: string) => void;
}

const fade = 150;
const mostReads = 4;
const mostTries = 5;
const retryTime = 1000;
const askEnded = "This was answered or taken back. What you wrote is in the box.";

let reads = 0;
const waitingReads: (() => void)[] = [];

/** Runs a few of the reads at a time. */
async function inTurn<Result>(read: () => Promise<Result>): Promise<Result> {
  if (reads >= mostReads) await new Promise<void>((resolve) => waitingReads.push(resolve));
  reads++;
  try {
    return await read();
  } finally {
    reads--;
    waitingReads.shift()?.();
  }
}

const sameFields = <Value extends object>(a: Value, b: Value) =>
  (Object.keys({ ...a, ...b }) as (keyof Value)[]).every((key) => a[key] === b[key]);

const sameList = <Value>(a: readonly Value[], b: readonly Value[]) =>
  a.length === b.length && a.every((value, index) => value === b[index]);

function isStill() {
  return globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
}

const keyOf = ({ kind, session, id }: KeptCard) =>
  kind === "ask" || session === null ? cardOfAsk(id) : cardOfRequest(session, id);

function createCards({ source, machine, mission }: ChatThreads, chat: string): ChatCards {
  const store = missionsOf(source, machine);
  const project = projectKey({ machine, id: mission });
  const chatKey = `${machine}/${chat}`;
  const kept = new Map(keptCards(chatKey).map((card) => [keyOf(card), card]));
  const listeners = new Set<() => void>();
  const details = new Map<string, RequestDetails>();
  const answers = new Map<string, AnsweredQuestion>();
  const reading = new Set<string>();
  const gone = new Set<string>();
  const leaving = new Map<string, ChatCard>();
  const words = new Map<string, string>();
  let stops: (() => void)[] = [];
  let cards: readonly ChatCard[] = [];
  let places: readonly CardPlace[] = [];
  let from: readonly unknown[] = [];
  /** Counts what changed here and not in the source. */
  let changes = 0;

  const sourceOf = (computer: string) => source.forMachine?.(computer) ?? source;
  const machineOfSession = (session: string) =>
    (source.forMachine && splitId(session)?.machine) || machine;
  const isAnswering = (computer: string) => ready(sourceOf(computer).getConnection());

  function waiting(sessions: readonly Session[]) {
    const asking = sessions.filter(waits);
    if (!asking.length) return [];
    const tree = families(sessions);
    return asking.flatMap((session) => {
      if (session.id === chat) return [];
      const owner = ownerOf(session, tree);
      const isOurs =
        owner?.kind === "mission" && owner.id === mission && owner.session.machine === machine;
      return isOurs ? [{ session, eldest: owner.session }] : [];
    });
  }

  function threadIn(detail: MissionDetail | undefined, part: string | null | undefined) {
    if (part == null) return null;
    const isKnown =
      !detail || store?.isOutdated(mission) || detail.parts.some((one) => one.id === part);
    return isKnown ? part : null;
  }

  function openCards(sessions: readonly Session[], detail: MissionDetail | undefined) {
    const stateOf = (key: string): CardState => (kept.get(key)?.isAway ? "away" : "open");
    const requests = waiting(sessions).map(({ session, eldest }): ChatCard => {
      const { id, seq, at } = session.request;
      const key = cardOfRequest(session.id, id);
      const thread = threadIn(detail, eldest.mission?.part);
      return {
        about: "request",
        place: { key, about: "request", thread, at, isOpen: true },
        state: stateOf(key),
        session: session.id,
        machine: session.machine,
        id,
        seq,
        asking: session,
        asker: thread !== null && session.id !== eldest.id ? sessionTitle(session) : null,
        answered: undefined,
      };
    });
    const asks = (detail?.asks ?? []).map((ask): ChatCard => {
      const key = cardOfAsk(ask.id);
      const thread = threadIn(detail, ask.part);
      return {
        about: "ask",
        place: { key, about: "ask", thread, at: ask.at, isOpen: true },
        state: stateOf(key),
        ask,
      };
    });
    return [...requests, ...asks];
  }

  const answeredCard = (key: string, card: KeptCard): ChatCard => ({
    about: "request",
    place: {
      key,
      about: "request",
      thread: card.thread,
      at: card.at,
      isOpen: false,
      told: card.told,
    },
    state: "answered",
    session: card.session!,
    machine: machineOfSession(card.session!),
    id: card.id,
    seq: card.seq,
    asking: undefined,
    asker: null,
    answered: answers.get(key),
  });

  function isArchived() {
    const row = store?.snapshot().rows.get(mission);
    return (row?.data.archivedAt ?? store?.known(mission)?.mission.archivedAt ?? null) !== null;
  }

  /** The cards as they are now, of which those that did not change stay the same objects. */
  function read(): readonly ChatCard[] {
    const sessions = source.getState()?.sessions;
    const detail = store?.known(mission);
    const now = [sessions, detail, isArchived(), changes];
    if (!sessions || sameList(from, now)) return cards;
    from = now;
    const all = openCards(sessions, detail);
    const asked = new Set(all.map(({ place }) => place.key));
    const open = isArchived() ? [] : all;
    const answered = [...kept].flatMap(([key, card]) =>
      card.kind !== "question" || asked.has(key) || gone.has(key) ? [] : [answeredCard(key, card)],
    );
    for (const key of asked) leaving.delete(key);
    const before = new Map(cards.map((card) => [card.place.key, card]));
    const next = [...open, ...answered, ...leaving.values()].map((card) => {
      const old = before.get(card.place.key);
      if (!old) return card;
      const place = sameFields(old.place, card.place) ? old.place : card.place;
      const same = { ...card, place } as ChatCard;
      return sameFields(old, same) ? old : same;
    });
    cards = sameList(cards, next) ? cards : next;
    const nextPlaces = cards.flatMap((card) => (isFolderCard(card) ? [] : [card.place]));
    places = sameList(places, nextPlaces) ? places : nextPlaces;
    return cards;
  }

  const keptOf = ({ state, place: { key, at, thread }, ...card }: ChatCard): KeptCard => ({
    ...(card.about === "ask"
      ? { kind: "ask", session: null, id: card.ask.id, seq: 0 }
      : {
          kind: card.asking?.request.kind === "question" || !card.asking ? "question" : "request",
          session: card.session,
          id: card.id,
          seq: card.seq,
        }),
    at,
    thread,
    isAway: state === "away",
    told: kept.get(key)?.told,
  });

  /** Whether it is certain that a card that is not there any more was answered or taken back. */
  function hasEnded(card: KeptCard) {
    if (isArchived()) return false;
    if (card.kind === "ask") return !!store?.known(mission) && !store.isOutdated(mission);
    const sessions = source.getState()?.sessions;
    return !!sessions && isAnswering(machineOfSession(card.session!));
  }

  function moveWords(ask: string) {
    const text = words.get(ask)?.trim();
    words.delete(ask);
    if (text) keepWords(sessionDraft(sourceOf(machine), chat), text, { note: askEnded });
  }

  /** Stores the questions that came up and drops what ended. */
  function reconcile(before: readonly ChatCard[]) {
    const shown = new Map(read().map((card) => [card.place.key, card]));
    const keep = [...shown.values()].filter(
      (card) =>
        card.about === "request" &&
        card.asking?.request.kind === "question" &&
        card.state !== "leaving" &&
        !kept.has(card.place.key),
    );
    const drop = [...kept].flatMap(([key, card]) =>
      card.kind !== "question" && !shown.has(key) && hasEnded(card) ? [card] : [],
    );
    for (const card of keep.map(keptOf)) kept.set(keyOf(card), card);
    for (const card of drop) kept.delete(keyOf(card));
    changeKeptCards(chatKey, { keep: keep.map(keptOf), drop });
    for (const card of before) {
      const { key } = card.place;
      if (card.state !== "open" || shown.has(key) || leaving.has(key) || isStill()) continue;
      leaving.set(key, { ...card, state: "leaving" });
      changes++;
      setTimeout(() => {
        if (leaving.delete(key)) changed();
      }, fade);
    }
    const asks = store?.known(mission)?.asks;
    if (asks && !store!.isOutdated(mission))
      for (const ask of words.keys()) if (!asks.some(({ id }) => id === ask)) moveWords(ask);
    noteOpenCards(
      project,
      read().flatMap(({ state, place }) => (state === "open" ? [place.key] : [])),
    );
  }

  function look() {
    const before = cards;
    reconcile(before);
    if (read() === before) return;
    for (const listener of listeners) listener();
  }

  function changed() {
    changes++;
    look();
  }

  async function readAnswer(key: string) {
    const card = kept.get(key);
    if (!card?.session || answers.has(key) || reading.has(key)) return;
    const computer = machineOfSession(card.session);
    const own = sourceOf(computer);
    const isListed = () => own.getState()?.sessions.some(({ id }) => id === card.session);
    reading.add(key);
    try {
      for (let tries = 0; tries < mostTries && isAnswering(computer); tries++) {
        const item = await inTurn(() => fetchRequest(own, card.session!, card));
        if (!item) {
          gone.add(key);
        } else if (item.outcome !== "open") {
          if (item.details.kind === "question") answers.set(key, item as AnsweredQuestion);
          else gone.add(key);
        }
        if (gone.has(key) || answers.has(key)) break;
        await new Promise((resolve) => setTimeout(resolve, retryTime));
      }
    } catch {
      if (isAnswering(computer) && own.getState() && !isListed()) gone.add(key);
    } finally {
      reading.delete(key);
    }
    if (gone.has(key)) {
      kept.delete(key);
      changeKeptCards(chatKey, { drop: [card] });
    }
    if (gone.has(key) || answers.has(key)) changed();
  }

  return {
    cards: read,
    places() {
      read();
      return places;
    },
    subscribe(listener) {
      if (!listeners.size) {
        reconcile([]);
        stops = [source.subscribe(look), ...(store ? [store.subscribe(look)] : [])];
      }
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
        if (listeners.size) return;
        for (const stop of stops) stop();
        stops = [];
        noteOpenCards(project, []);
      };
    },
    setAway(key, isAway) {
      const card = read().find(({ place }) => place.key === key);
      if (!card || (card.state !== "open" && card.state !== "away")) return;
      const now = { ...keptOf(card), isAway };
      const isKept = isAway || now.kind === "question";
      if (isKept) kept.set(key, now);
      else kept.delete(key);
      changeKeptCards(chatKey, isKept ? { keep: [now] } : { drop: [now] });
      changed();
    },
    remember(placed) {
      const keep = placed.flatMap(({ card: { key, isOpen }, told }) => {
        const card = kept.get(key);
        const isNew = card?.kind === "question" && told !== null && told > (card.told ?? -1);
        return isOpen && isNew ? [{ ...card, told }] : [];
      });
      for (const card of keep) kept.set(keyOf(card), card);
      changeKeptCards(chatKey, { keep });
    },
    readAnswer: (key) => void readAnswer(key),
    details,
    wordsFor: (ask) => words.get(ask) ?? "",
    write: (ask, text) => void words.set(ask, text),
    moveWords,
  };
}

const known = new WeakMap<SessionSource, Map<string, ChatCards>>();

/** The cards of the chat of a project, the same object for everyone who asks. */
export function chatCards(threads: ChatThreads, chat: string): ChatCards {
  const source = threads.source.forMachine?.(threads.machine) ?? threads.source;
  let ofSource = known.get(source);
  if (!ofSource) known.set(source, (ofSource = new Map<string, ChatCards>()));
  const key = JSON.stringify([threads.machine, threads.mission, chat]);
  let cards = ofSource.get(key);
  if (!cards) ofSource.set(key, (cards = createCards({ ...threads, source }, chat)));
  return cards;
}
