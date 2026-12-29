import type { ThreadNote } from "../missions";
import { startsTurn, type ThreadsItem, type TimelineItem, type UserMessage } from "./model";
import type { ReaderRow, RequestRow } from "./reader";
import { isStep, type TimelineRow } from "./work";

/** How many lines stand at one sentence before they are only counted. */
export const mostLines = 4;

type Side = "above" | "below";
/** The sentence that each item about threads stands at, by the ids of both. */
export type Places = ReadonlyMap<string, { sentence: string; side: Side }>;
type ReadRow = ReaderRow | RequestRow;
type EntryRow = Extract<TimelineRow, { kind: "entry" }>;

const itemOf = (row: ReadRow | TimelineRow): TimelineItem | undefined =>
  row.kind === "entry" ? row.item : undefined;

/** Whether the coordinator says something here. */
export const isSentence = (item: TimelineItem | undefined) =>
  item?.kind === "agent" && item.text.trim() !== "";

export const isNewsItem = (
  item: TimelineItem | undefined,
): item is UserMessage & Required<Pick<UserMessage, "news">> =>
  item?.kind === "user" && item.news !== undefined;

const sentIntoTurn = (item: TimelineItem | undefined) =>
  item?.kind === "user" && !item.news && !item.turn;

export const beginsTurn = (item: TimelineItem | undefined) =>
  item !== undefined && startsTurn(item) && !sentIntoTurn(item);

export const endsTurn = (item: TimelineItem | undefined) =>
  item?.kind === "turn-end" || item?.kind === "agent-switch" || item?.kind === "session-move";

/** Finds the row that a line about threads stands at, from the row of its own in the same turn. */
type Rule = (
  turn: readonly ReadRow[],
  at: number,
  isUnderNews: (sentence: number) => boolean,
) => { at: number; side: Side } | undefined;

const isSentenceRow = (row: ReadRow) => isSentence(itemOf(row));
const sentenceBefore = (turn: readonly ReadRow[], at: number) =>
  turn.slice(0, at).findLastIndex(isSentenceRow);
const sentenceAfter = (turn: readonly ReadRow[], at: number) =>
  turn.findIndex((row, index) => index > at && isSentenceRow(row));

const belowSentence: Rule = (turn, at) => {
  const before = sentenceBefore(turn, at);
  const found = before >= 0 ? before : sentenceAfter(turn, at);
  return found < 0 ? undefined : { at: found, side: "below" };
};

/** Where the line of each `act` stands. One without a rule stays where it is. */
const rules: Readonly<Record<string, Rule>> = {
  started: belowSentence,
  suggested: belowSentence,
  sent(turn, at, isUnderNews) {
    const before = sentenceBefore(turn, at);
    const isInterrupted = turn.slice(before + 1, at).some((row) => sentIntoTurn(itemOf(row)));
    const fits = before >= 0 && !isInterrupted && !isUnderNews(before);
    const found = fits ? before : sentenceAfter(turn, at);
    return found < 0 ? undefined : { at: found, side: "above" };
  },
};

/** Whether the item is a card with threads that a person can start. */
export const isSuggested = (
  item: TimelineItem | undefined,
): item is ThreadsItem & { act: "suggested" } =>
  item?.kind === "threads" && item.act === "suggested";

const ruleOf = (item: TimelineItem | undefined) =>
  item?.kind === "threads" && Object.hasOwn(rules, item.act) ? rules[item.act] : undefined;

function turnsIn(rows: readonly ReadRow[]) {
  const turns: ReadRow[][] = [];
  let turn: ReadRow[] = [];
  const next = () => {
    if (turn.length) turns.push(turn);
    turn = [];
  };
  for (const row of rows) {
    const item = itemOf(row);
    if (beginsTurn(item) || endsTurn(item)) next();
    if (!endsTurn(item)) turn.push(row);
  }
  next();
  return turns;
}

/**
 * Where the items about threads stand among the rows that the reader shows: one that is not in the
 * result keeps its own place. `joinsSteps` says whether the steps after news are in its row.
 */
export function placeNotes(rows: readonly ReadRow[], joinsSteps: boolean): Places {
  const places = new Map<string, { sentence: string; side: Side }>();
  if (!rows.some((row) => ruleOf(itemOf(row)))) return places;
  for (const turn of turnsIn(rows)) {
    const isUnderNews = (sentence: number) => {
      const above = turn
        .slice(0, sentence)
        .findLast(
          (row) => !ruleOf(itemOf(row)) && !(joinsSteps && (row.kind === "changes" || isStep(row))),
        );
      return above !== undefined && isNewsItem(itemOf(above));
    };
    turn.forEach((row, index) => {
      const item = itemOf(row);
      const found = ruleOf(item)?.(turn, index, isUnderNews);
      const sentence = found && itemOf(turn[found.at]!);
      if (item && sentence) places.set(item.id, { sentence: sentence.id, side: found.side });
    });
  }
  return places;
}

const known = new WeakMap<TimelineItem, readonly ThreadNote[]>();

/** What an item says of each of its threads. The same objects for the same item. */
export function notesOf(item: ThreadsItem | UserMessage): readonly ThreadNote[] {
  const before = known.get(item);
  if (before) return before;
  const [act, threads] =
    item.kind === "threads" ? [item.act, item.threads] : ["news", item.news?.threads ?? []];
  const notes = threads.map((thread) => ({ act, thread, seq: item.seq }));
  known.set(item, notes);
  return notes;
}

/** Each thread once, in its first place and with what was said of it last. */
export function oncePerThread(notes: readonly ThreadNote[]): readonly ThreadNote[] {
  return [...new Map(notes.map((note) => [note.thread.id, note])).values()];
}

/** Gives each sentence the lines and the cards with suggestions that stand at it. */
export function hangNotes(
  rows: readonly TimelineRow[],
  items: readonly TimelineItem[],
  places: Places,
): readonly TimelineRow[] {
  if (!places.size) return rows;
  const sides = { above: new Map<string, ThreadNote[]>(), below: new Map<string, ThreadNote[]>() };
  const cards = new Map<string, ThreadsItem[]>();
  for (const item of items) {
    const place = places.get(item.id);
    if (!place || item.kind !== "threads") continue;
    if (isSuggested(item)) {
      cards.set(place.sentence, [...(cards.get(place.sentence) ?? []), item]);
      continue;
    }
    const notes = sides[place.side].get(place.sentence) ?? [];
    notes.push(...notesOf(item));
    sides[place.side].set(place.sentence, notes);
  }
  return rows.map((row) => {
    if (row.kind !== "entry") return row;
    const above = sides.above.get(row.item.id);
    const below = sides.below.get(row.item.id);
    const suggested = cards.get(row.item.id);
    return above || below || suggested
      ? {
          ...row,
          ...(above && { above: oncePerThread(above) }),
          ...(below && { below: oncePerThread(below) }),
          ...(suggested && { suggested }),
        }
      : row;
  });
}

const isSentenceEntry = (row: TimelineRow | undefined): row is EntryRow =>
  row?.kind === "entry" && isSentence(row.item);

/** Makes news that touches the sentence below it the one line above that. */
export function leadNews(rows: readonly TimelineRow[]): readonly TimelineRow[] {
  const leads = (index: number) => {
    const row = rows[index];
    const next = rows[index + 1];
    return row?.kind === "news" && row.notes.length > 0 && isSentenceEntry(next) && !next.mark;
  };
  if (!rows.some((_, index) => leads(index))) return rows;
  return rows.map((row, index) => {
    if (row.kind === "news" && leads(index)) {
      const next = rows[index + 1] as EntryRow;
      const notes = next.above ? withMore(row.notes, next.above) : row.notes;
      return { ...row, notes, leads: true };
    }
    if (row.kind === "entry" && leads(index - 1)) {
      const { above: _, ...rest } = row;
      return { ...rest, tight: true };
    }
    return row;
  });
}

function withMore(notes: readonly ThreadNote[], more: readonly ThreadNote[]) {
  const ids = new Set(notes.map(({ thread }) => thread.id));
  return [...notes, ...more.filter(({ thread }) => !ids.has(thread.id))];
}

/**
 * Where the first threads started since the person wrote last stand: the id of the item of that
 * row, and when they wrote. A person who wrote nothing yet counts as one who wrote before all, once
 * the whole conversation is there. Null when nothing was started since, or when it is not known.
 */
export function firstLines(
  rows: readonly TimelineRow[],
  asked: UserMessage | undefined,
  isWhole: boolean,
): { item: string; since: number } | null {
  if (asked ? !asked.time : !isWhole) return null;
  const { seq: from, time: since } = asked ?? { seq: -1, time: 0 };
  const isLater = ({ act, seq }: ThreadNote) => act === "started" && seq > from;
  for (const row of rows) {
    if (row.kind !== "entry") continue;
    const notes = row.item.kind === "threads" ? notesOf(row.item) : (row.below ?? []);
    if (notes.some(isLater)) return { item: row.item.id, since };
  }
  return null;
}
