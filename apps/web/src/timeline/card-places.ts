import type { CardPlace } from "../missions";
import { rowKey } from "./keep-rows";
import {
  beginsTurn,
  endsTurn,
  isNewsItem,
  isSentence,
  isSuggested,
  mostLines,
  notesOf,
} from "./thread-notes";
import { isStep, type TimelineRow } from "./work";

/** Something that waits for the person, or waited, at its place in the chat of a project. */
export interface CardRow {
  kind: "card";
  card: CardPlace;
  /** The key of the row that it stands after, or null at the top. */
  after: string | null;
  /** Whether the row above names the thread already. */
  isNamed: boolean;
}

/** A row of the chat, once the cards stand among those of the conversation. */
export type PlacedRow = TimelineRow | CardRow;

export interface Loaded {
  /** Whether there are messages before the rows. */
  hasOlder: boolean;
  /** Whether there are messages after the rows. */
  hasNewer: boolean;
}

const itemOf = (row: TimelineRow | undefined) => (row?.kind === "entry" ? row.item : undefined);
const isSentenceRow = (row: TimelineRow | undefined) => isSentence(itemOf(row));

/** When a row began. Undefined for one that only stands with the row before it. */
function beganAt(row: TimelineRow): number | undefined {
  switch (row.kind) {
    case "entry":
      return row.item.time || undefined;
    case "files":
      return row.calls[0]!.time || undefined;
    case "work":
      return beganAt(row.steps[0]!);
    case "news":
      return beganAt(row.rows[0]!);
    default:
      return undefined;
  }
}

const isWork = (row: TimelineRow | undefined) =>
  row?.kind === "work" ||
  row?.kind === "files" ||
  row?.kind === "changes" ||
  (row?.kind === "entry" && isStep(row));

const isQuiet = (row: TimelineRow | undefined) => row?.kind === "news" || isWork(row);

/**
 * Where a card may stand that belongs after the row at `index`: not within news or steps, which
 * some modes show as one row, and not between news and the sentence that it leads to.
 */
function endOf(rows: readonly TimelineRow[], index: number) {
  let start = index;
  while (isWork(rows[start])) start--;
  const isNews = rows[start]?.kind === "news";
  let end = index;
  while (isNews ? isQuiet(rows[end + 1]) : isWork(rows[end + 1])) end++;
  const namesThreads = rows
    .slice(start, end + 1)
    .some((row) => row.kind === "news" && row.notes.length > 0);
  return namesThreads && isSentenceRow(rows[end + 1]) ? end + 1 : end;
}

const reports = (row: TimelineRow, { thread, at }: CardPlace) =>
  row.kind === "news" &&
  row.rows.some((inner) => {
    const item = itemOf(inner);
    return (
      isNewsItem(item) && item.time >= at && item.news.threads?.some(({ id }) => id === thread)
    );
  });

function rowBefore(rows: readonly TimelineRow[], at: number) {
  let index = rows.findLastIndex((row) => (beganAt(row) ?? Infinity) <= at);
  if (index < 0) return -1;
  while (rows[index + 1] && beganAt(rows[index + 1]!) === undefined) index++;
  return index;
}

const begins = (row: TimelineRow) => row.kind === "news" || beginsTurn(itemOf(row));

/** The sentence that says in the same turn what is asked, from the last row before that. */
function announcement(rows: readonly TimelineRow[], from: number) {
  for (let index = from; index >= 0; index--) {
    if (isSentenceRow(rows[index])) return index;
    if (begins(rows[index]!) || endsTurn(itemOf(rows[index]))) break;
  }
  for (let index = from + 1; index < rows.length; index++) {
    if (isSentenceRow(rows[index])) return index;
    if (begins(rows[index]!) || endsTurn(itemOf(rows[index]))) break;
  }
  return -1;
}

/** The row after which a card stands. `undefined` when its place is not on the page. */
function placeOfCard(rows: readonly TimelineRow[], card: CardPlace, loaded: Loaded) {
  const told =
    card.about === "request" && card.thread !== null
      ? rows.findIndex((row) => reports(row, card))
      : -1;
  if (told >= 0) return endOf(rows, told);
  const before = rowBefore(rows, card.at);
  if (before < 0) return !loaded.hasOlder || card.isOpen ? -1 : undefined;
  const said = card.about === "ask" ? announcement(rows, before) : -1;
  if (said >= 0) return said;
  const end = endOf(rows, before);
  return loaded.hasNewer && end === rows.length - 1 ? undefined : end;
}

const isOnly = (notes: readonly { thread: { id: string } }[] | undefined, thread: string) =>
  notes?.length === 1 && notes[0]!.thread.id === thread;

function isNamedBy(rows: readonly TimelineRow[], index: number, thread: string | null) {
  const row = rows[index];
  if (thread === null || row?.kind !== "entry") return false;
  if (row.suggested || isSuggested(row.item)) return false;
  const lines = row.item.kind === "threads" ? notesOf(row.item) : (row.below ?? []);
  if (lines.length) return lines.length <= mostLines && lines.at(-1)!.thread.id === thread;
  if (!isSentence(row.item)) return false;
  const news = rows[index - 1];
  return news?.kind === "news" && news.leads
    ? isOnly(news.notes, thread)
    : isOnly(row.above, thread);
}

/**
 * Puts the cards among the rows of the chat. A card is not placed when its place is not on the
 * page, unless it is open and its place is further up: then it stands above everything.
 */
export function placeCards(
  rows: readonly TimelineRow[],
  cards: readonly CardPlace[],
  loaded: Loaded,
): readonly PlacedRow[] {
  const placed = new Map<number, CardPlace[]>();
  for (const card of cards) {
    const index = placeOfCard(rows, card, loaded);
    if (index === undefined) continue;
    const after = rows[index + 1]?.kind === "made" ? index + 1 : index;
    placed.set(after, [...(placed.get(after) ?? []), card]);
  }
  if (!placed.size) return rows;
  const rowsOf = (index: number) =>
    (placed.get(index) ?? [])
      .toSorted((a, b) => a.at - b.at)
      .map((card, nth): CardRow => ({
        kind: "card",
        card,
        after: index < 0 ? null : rowKey(rows[index]!),
        isNamed: nth === 0 && isNamedBy(rows, index, card.thread),
      }));
  return [...rowsOf(-1), ...rows.flatMap((row, index) => [row, ...rowsOf(index)])];
}
