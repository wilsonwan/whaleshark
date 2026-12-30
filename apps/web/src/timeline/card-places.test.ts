import { describe, expect, test } from "vite-plus/test";
import type { CardPlace } from "../missions";
import { agentItem, toolItem, turnEndItem, userItem } from "../test/timeline";
import { type Loaded, placeCards, type PlacedRow } from "./card-places";
import { conversationRows } from "./conversation-rows";
import { rowKey } from "./keep-rows";
import type { ThreadsItem, TimelineItem } from "./model";
import { createRestReader } from "./rest";
import type { TimelineRow } from "./work";

const modes = ["Minimal", "Balanced", "Full"] as const;
const turn = { model: null, effort: null };
const mention = (id: string) => ({ id, session: null, title: id });

type Make = (seq: number, time: number) => TimelineItem;
const asks: Make = (seq, time) => userItem(seq, "Ask", { turn, time });
const steers: Make = (seq, time) => userItem(seq, "Also", { time, continuesTurn: true });
const says =
  (text: string): Make =>
  (seq, time) =>
    agentItem(seq, text, { time });
const list = (...ids: string[]) => `Open: ${ids.map((id) => `[${id}](thread:${id})`).join(", ")}`;
const lists = (...ids: string[]) => says(list(...ids));
const writes: Make = (seq, time) => agentItem(seq, list("A"), { time, streaming: true });
const reminds: Make = (seq, time) => userItem(seq, "Checks", { turn, time, automatic: "checks" });
const works: Make = (seq, time) => ({
  ...toolItem(seq, { kind: "command", command: "ls", output: "", exitCode: 0 } as never),
  time,
});
const ends: Make = (seq, time) => ({ ...turnEndItem(seq, "stopped"), time });
const about =
  (act: string, ...ids: string[]): Make =>
  (seq, time) =>
    ({
      id: `i${seq}`,
      kind: "threads",
      seq,
      rev: seq,
      time,
      act,
      threads: ids.map(mention),
    }) as ThreadsItem;
const news =
  (...ids: string[]): Make =>
  (seq, time) =>
    userItem(seq, "News", {
      turn,
      time,
      automatic: "mission",
      news: {
        reported: ids.length,
        merged: 0,
        decided: 0,
        ...(ids.length && { threads: ids.map(mention) }),
      },
    });

/** Stands in the list of items for the moment at which a card came up. */
interface Moment {
  card: Omit<CardPlace, "at">;
}
const moment = (key: string, fields: Partial<CardPlace> = {}): Moment => ({
  card: { key, about: "request", thread: key, isOpen: true, ...fields },
});
const card = moment("A");
const ask = moment("ask", { about: "ask", thread: null });
const answered = moment("A", { isOpen: false });
const answeredAt = (told: number) => moment("A", { isOpen: false, told });

function build(entries: readonly (Make | Moment)[]) {
  const cards: CardPlace[] = [];
  const items: TimelineItem[] = [];
  entries.forEach((entry, index) => {
    const time = 1_000 + index * 10;
    if (typeof entry === "function") items.push(entry(index + 1, time));
    else cards.push({ ...entry.card, at: time });
  });
  return { items, cards };
}

const whole: Loaded = { hasOlder: false, hasNewer: false, rested: Infinity };
const atRest = { hasOlder: false, hasNewer: false, isActive: false };

function words(row: PlacedRow): string | null {
  if (row.kind === "card") return `(${row.card.key}${row.isNamed ? ", named" : ""})`;
  if (row.kind === "news") return "news";
  if (row.kind !== "entry") return null;
  const { item } = row;
  if (item.kind === "threads") return "line";
  return item.kind === "agent" || item.kind === "user"
    ? item.text.replaceAll(/\[(\w+)\]\(thread:\w+\)/g, "$1")
    : null;
}

/** The rows in short words, without steps and ends of turns, and with news that follows news left out. */
function show(
  { items, cards }: ReturnType<typeof build>,
  mode: (typeof modes)[number],
  loaded = atRest,
  restOf = createRestReader(),
) {
  const rested = restOf(items, loaded);
  const conversation = conversationRows({ items, mode, active: loaded.isActive, rested });
  const rows = placeCards(conversation, cards, { ...loaded, rested });
  return rows
    .map(words)
    .filter((word) => word !== null)
    .filter((word, index, all) => word !== "news" || all[index - 1] !== "news");
}

interface Case {
  name: string;
  items: (Make | Moment)[];
  rows: string[];
  /** Where only the last sentence of a turn is shown. */
  minimal?: string[];
  loaded?: Partial<typeof atRest>;
}

const cases: Case[] = [
  {
    name: "a question right after a card with suggestions keeps its head",
    items: [asks, says("One."), about("started", "A"), about("suggested", "A"), card],
    rows: ["Ask", "One.", "(A)"],
  },
  {
    name: "the same after a card that stands alone",
    items: [asks, about("suggested", "A"), card],
    rows: ["Ask", "line", "(A)"],
  },
  {
    name: "a question that nobody told of yet stands at the end",
    items: [asks, says("One."), card],
    rows: ["Ask", "One.", "(A)"],
  },
  {
    name: "a question stays where it came up while the chat goes on",
    items: [asks, says("One."), card, asks, says("Two.")],
    rows: ["Ask", "One.", "(A)", "Ask", "Two."],
  },
  {
    name: "the sentence about the news stands above the question",
    items: [asks, says("One."), card, news("A"), says("Your question is ready.")],
    rows: ["Ask", "One.", "news", "Your question is ready.", "(A, named)"],
  },
  {
    name: "news that leads to no sentence yet stands above the question",
    items: [asks, says("One."), card, news("A"), works],
    rows: ["Ask", "One.", "news", "(A)"],
  },
  {
    name: "a message between the news and the next sentence keeps them apart",
    items: [asks, says("One."), card, news("A"), works, steers, says("Two.")],
    rows: ["Ask", "One.", "news", "(A)", "Also", "Two."],
  },
  {
    name: "news about another thread moves nothing",
    items: [asks, says("One."), card, news("B"), says("B is done.")],
    rows: ["Ask", "One.", "(A)", "news", "B is done."],
  },
  {
    name: "news from before the question does not count",
    items: [asks, news("A"), says("A began."), asks, says("One."), card],
    rows: ["Ask", "news", "A began.", "Ask", "One.", "(A)"],
  },
  {
    name: "a sentence keeps all its lines above the question",
    items: [asks, card, news("A"), says("One."), about("started", "B", "C")],
    rows: ["Ask", "news", "One.", "(A)"],
  },
  {
    name: "a sentence whose last line is of the thread names it",
    items: [asks, says("One."), about("started", "B", "A"), card],
    rows: ["Ask", "One.", "(A, named)"],
  },
  {
    name: "a line among those that are only counted does not name it",
    items: [asks, says("One."), about("started", "B", "C", "D", "E", "A"), card],
    rows: ["Ask", "One.", "(A)"],
  },
  {
    name: "a message of the person between the question and the news stays above it",
    items: [asks, says("One."), card, asks, says("Two."), ends, news("A"), says("Three.")],
    rows: ["Ask", "One.", "Ask", "Two.", "news", "Three.", "(A, named)"],
  },
  {
    name: "a second question of a thread waits for news of its own",
    items: [asks, says("One."), answered, news("A"), says("Two."), moment("A2", { thread: "A" })],
    rows: ["Ask", "One.", "news", "Two.", "(A, named)", "(A2)"],
  },
  {
    name: "two threads in one piece of news stand there by how long they wait",
    items: [asks, says("One."), moment("B"), card, news("A", "B"), says("Both ask.")],
    rows: ["Ask", "One.", "news", "Both ask.", "(B)", "(A)"],
  },
  {
    name: "a question in a run of steps stands after it",
    items: [asks, works, card, works, says("One.")],
    rows: ["Ask", "(A)", "One."],
  },
  {
    name: "a question between a line and its sentence stands after the sentence",
    items: [asks, says("One."), news("B"), card, works, says("B is done.")],
    rows: ["Ask", "One.", "news", "B is done.", "(A)"],
  },
  {
    name: "news without threads belongs to no sentence",
    items: [asks, says("One."), news(), card, says("Good.")],
    rows: ["Ask", "One.", "news", "(A)", "Good."],
  },
  {
    name: "what the coordinator asks stands below the sentence before it",
    items: [asks, says("Which month?"), works, ask, works, ends, asks],
    rows: ["Ask", "Which month?", "(ask)", "Ask"],
    minimal: ["Ask", "(ask)", "Ask"],
  },
  {
    name: "what the coordinator asks stands below the sentence after it",
    items: [asks, works, ask, works, says("Which month?"), asks, says("Two.")],
    rows: ["Ask", "Which month?", "(ask)", "Ask", "Two."],
  },
  {
    name: "what the coordinator asks stands below the lines of its sentence",
    items: [asks, says("Which month?"), about("started", "B"), ask],
    rows: ["Ask", "Which month?", "(ask)"],
  },
  {
    name: "what the coordinator asks without a sentence stands where it came up",
    items: [asks, says("One."), ends, asks, works, ask, ends, asks, says("Two.")],
    rows: ["Ask", "One.", "Ask", "(ask)", "Ask", "Two."],
  },
  {
    name: "an open question from before the page stands above everything",
    items: [card, asks, says("One.")],
    rows: ["(A)", "Ask", "One."],
    loaded: { hasOlder: true },
  },
  {
    name: "an answered question from before the page is not there",
    items: [answered, asks, says("One.")],
    rows: ["Ask", "One."],
    loaded: { hasOlder: true },
  },
  {
    name: "an answered question from before the first message stands above it",
    items: [answered, asks, says("One.")],
    rows: ["(A)", "Ask", "One."],
  },
  {
    name: "a question that may belong after the page is not there yet",
    items: [asks, says("One."), card],
    rows: ["Ask", "One."],
    loaded: { hasNewer: true },
  },
  {
    name: "a question within an older page is there",
    items: [asks, says("One."), card, asks, says("Two.")],
    rows: ["Ask", "One.", "(A)", "Ask", "Two."],
    loaded: { hasNewer: true },
  },
  {
    name: "a chat without a message shows the question",
    items: [card],
    rows: ["(A)"],
  },
  {
    name: "an answer that names the thread",
    items: [asks, says("One."), card, asks, lists("A")],
    rows: ["Ask", "One.", "Ask", "Open: A", "(A)"],
  },
  {
    name: "an answer that names another thread",
    items: [asks, says("One."), card, asks, lists("AB")],
    rows: ["Ask", "One.", "(A)", "Ask", "Open: AB"],
  },
  {
    name: "an answer that names two that wait",
    items: [asks, says("One."), moment("B"), card, asks, lists("A", "B")],
    rows: ["Ask", "One.", "Ask", "Open: A, B", "(B)", "(A)"],
  },
  {
    name: "two answers that name it",
    items: [asks, says("One."), card, asks, lists("A"), asks, lists("A", "B"), asks, says("Two.")],
    rows: ["Ask", "One.", "Ask", "Open: A", "Ask", "Open: A, B", "(A)", "Ask", "Two."],
  },
  {
    name: "an answer to a message that was sent into a running turn",
    items: [asks, works, card, steers, lists("A")],
    rows: ["Ask", "Also", "Open: A", "(A)"],
  },
  {
    name: "an answer that still streams",
    items: [asks, says("One."), card, asks, writes],
    rows: ["Ask", "One.", "(A)", "Ask", "Open: A"],
    minimal: ["Ask", "One.", "(A)", "Ask"],
    loaded: { isActive: true },
  },
  {
    name: "an answer that still streams while the coordinator is not known to work",
    items: [asks, says("One."), card, asks, writes],
    rows: ["Ask", "One.", "(A)", "Ask", "Open: A"],
  },
  {
    name: "an answer that is complete while the coordinator still works",
    items: [asks, says("One."), card, asks, lists("A")],
    rows: ["Ask", "One.", "(A)", "Ask", "Open: A"],
    minimal: ["Ask", "One.", "(A)", "Ask"],
    loaded: { isActive: true },
  },
  {
    name: "an answer that another item ends while the coordinator works again",
    items: [
      asks,
      says("One."),
      card,
      asks,
      lists("A"),
      (seq, time) => userItem(seq, "Also", { turn, time }),
    ],
    rows: ["Ask", "One.", "Ask", "Open: A", "(A)", "Also"],
    loaded: { isActive: true },
  },
  {
    name: "a card stays visible when steering leaves the update hidden",
    items: [asks, says("One."), card, asks, lists("A"), steers],
    rows: ["Ask", "One.", "Ask", "Open: A", "(A)", "Also"],
    minimal: ["Ask", "One.", "(A)", "Ask", "Also"],
    loaded: { isActive: true },
  },
  {
    name: "a report after news of another thread that names it",
    items: [asks, says("One."), card, news("B"), lists("A", "B")],
    rows: ["Ask", "One.", "(A)", "news", "Open: A, B"],
  },
  {
    name: "a report after an automatic message that names it",
    items: [asks, says("One."), card, reminds, lists("A")],
    rows: ["Ask", "One.", "(A)", "Checks", "Open: A"],
  },
  {
    name: "an answer before news about the thread",
    items: [asks, says("One."), card, asks, lists("A"), news("A"), says("Two.")],
    rows: ["Ask", "One.", "Ask", "Open: A", "news", "Two.", "(A, named)"],
  },
  {
    name: "an answer after news about the thread",
    items: [asks, says("One."), card, news("A"), says("Two."), asks, lists("A")],
    rows: ["Ask", "One.", "news", "Two.", "Ask", "Open: A", "(A)"],
  },
  {
    name: "an answer from before the question",
    items: [asks, lists("A"), asks, says("One."), card, asks, says("Two.")],
    rows: ["Ask", "Open: A", "Ask", "One.", "(A)", "Ask", "Two."],
  },
  {
    name: "an answer of two messages of which the first names it",
    items: [asks, says("One."), card, asks, lists("A"), works, says("Two.")],
    rows: ["Ask", "One.", "Ask", "Open: A", "Two.", "(A)"],
    minimal: ["Ask", "One.", "(A)", "Ask", "Two."],
  },
  {
    name: "what the coordinator asks about the thread of an answer",
    items: [asks, says("Which?"), moment("A", { about: "ask" }), asks, lists("A")],
    rows: ["Ask", "Which?", "(A)", "Ask", "Open: A"],
  },
  {
    name: "answered below an answer",
    items: [asks, answeredAt(4), asks, lists("A"), asks, lists("A"), news("A"), says("Two.")],
    rows: ["Ask", "Ask", "Open: A", "(A)", "Ask", "Open: A", "news", "Two."],
  },
  {
    name: "answered below its news",
    items: [asks, answeredAt(3), news("A"), says("Two."), asks, lists("A"), news("A")],
    rows: ["Ask", "news", "Two.", "(A, named)", "Ask", "Open: A", "news"],
  },
  {
    name: "answered where it came up",
    items: [asks, answeredAt(0), asks, lists("A"), news("A"), says("Two.")],
    rows: ["Ask", "(A)", "Ask", "Open: A", "news", "Two."],
  },
  {
    name: "answered at a place that nobody kept",
    items: [asks, answered, asks, lists("A"), news("A"), says("Two."), asks, lists("A")],
    rows: ["Ask", "Ask", "Open: A", "news", "Two.", "(A, named)", "Ask", "Open: A"],
  },
  {
    name: "an answer that nobody kept",
    items: [asks, answered, asks, lists("A")],
    rows: ["Ask", "(A)", "Ask", "Open: A"],
  },
  {
    name: "an answer whose question is on an older page",
    items: [card, lists("A"), asks, says("One.")],
    rows: ["(A)", "Open: A", "Ask", "One."],
    loaded: { hasOlder: true },
  },
  {
    name: "answered below an answer on an older page",
    items: [answeredAt(2), lists("A"), asks, says("One.")],
    rows: ["Open: A", "Ask", "One."],
    loaded: { hasOlder: true },
  },
  {
    name: "an answer that may go on after the page",
    items: [asks, card, asks, lists("A")],
    rows: ["Ask", "(A)", "Ask", "Open: A"],
    loaded: { hasNewer: true },
  },
];

describe.each(modes)("in the mode %s", (mode) => {
  test.each(cases)("$name", ({ items, rows, minimal, loaded }) => {
    expect(show(build(items), mode, { ...atRest, ...loaded })).toEqual(
      mode === "Minimal" ? (minimal ?? rows) : rows,
    );
  });

  test("an answer keeps the card once it was at rest, also while the coordinator works again", () => {
    const { items, cards } = build([asks, says("One."), card, asks, lists("A"), works, writes]);
    const restOf = createRestReader();
    const shown = (count: number, isActive: boolean) =>
      show({ items: items.slice(0, count), cards }, mode, { ...atRest, isActive }, restOf);
    const before = ["Ask", "One.", "(A)", "Ask"];
    const after = ["Ask", "One.", "Ask", "Open: A", "(A)"];
    expect(shown(4, true)).toEqual(mode === "Minimal" ? before : [...before, "Open: A"]);
    expect(shown(4, false)).toEqual(after);
    expect(shown(4, true)).toEqual(after);
    if (mode !== "Minimal") expect(shown(6, true)).toEqual([...after, "Open: A"]);
  });
});

test("without a card the very same rows come back", () => {
  const { items } = build([asks, says("One."), news("A"), says("Two.")]);
  const rows = conversationRows({ items, mode: "Balanced", active: false });
  expect(placeCards(rows, [], whole)).toBe(rows);
  const cards = [{ ...answered.card, thread: "C", at: 1 }];
  expect(placeCards(rows, cards, { ...whole, hasOlder: true })).toBe(rows);
});

test("a card that comes leaves every other row the same object", () => {
  const { items, cards } = build([asks, says("One."), card, asks, says("Two.")]);
  const rows = conversationRows({ items, mode: "Balanced", active: false });
  const placed = placeCards(rows, cards, whole).filter((row) => row.kind !== "card");
  expect(placed.length).toBe(rows.length);
  expect(placed.every((row, index) => row === rows[index])).toBe(true);
});

const cardRows = (rows: readonly PlacedRow[]) => rows.filter((row) => row.kind === "card");

test("a card says which item gave it its place", () => {
  const told = (...entries: (Make | Moment)[]) => {
    const { items, cards } = build(entries);
    const rows = conversationRows({ items, mode: "Balanced", active: false });
    const [row] = cardRows(placeCards(rows, cards, { ...whole, hasOlder: entries[0] === card }));
    return [row!.told, row!.isAtAnswer];
  };
  expect(told(asks, card)).toEqual([0, false]);
  expect(told(asks, card, news("B"), news("A"), says("Two."))).toEqual([4, false]);
  expect(told(asks, card, asks, lists("A"), works, says("Two."), works)).toEqual([6, true]);
  expect(told(card, asks)).toEqual([null, false]);
});

test("a card below an answer stands before the steps that follow", () => {
  const { items, cards } = build([asks, card, asks, lists("A"), about("started", "B"), works]);
  const rows = conversationRows({ items, mode: "Full", active: false });
  const kinds = placeCards(rows, cards, whole).map((row) =>
    row.kind === "entry" ? row.item.kind : row.kind,
  );
  expect(kinds).toEqual(["user", "user", "agent", "card", "tool"]);
});

test("a card in which the person writes keeps its place while that is there", () => {
  const { items, cards } = build([asks, says("One."), card, asks, lists("A")]);
  const rowsOf = (count: number) =>
    conversationRows({ items: items.slice(0, count), mode: "Balanced", active: false });
  const [before] = cardRows(placeCards(rowsOf(3), cards, whole));
  const held = new Map([["A", before!]]);
  const now = (rows: readonly TimelineRow[]) =>
    cardRows(placeCards(rows, cards, whole, held)).map(({ after, told }) => [after, told]);
  expect(now(rowsOf(4))).toEqual([["entry:i2", 0]]);
  expect(now(rowsOf(4).filter((row) => rowKey(row) !== "entry:i2"))).toEqual([["entry:i5", 5]]);
});

test("a card in which the person writes stays above the page until its place is there", () => {
  const { items, cards } = build([asks, card, asks, lists("A"), asks]);
  const rowsFrom = (index: number) =>
    conversationRows({ items: items.slice(index), mode: "Balanced", active: false });
  const older = { ...whole, hasOlder: true };
  const [before] = cardRows(placeCards(rowsFrom(2), cards, older));
  const now = (rows: readonly TimelineRow[], loaded: Loaded) =>
    cardRows(placeCards(rows, cards, loaded, new Map([["A", before!]]))).map(({ after }) => after);
  expect(now(rowsFrom(1), older)).toEqual([null]);
  expect(now(rowsFrom(0), whole)).toEqual(["entry:i1"]);
});
