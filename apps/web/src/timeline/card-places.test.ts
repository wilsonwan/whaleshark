import { describe, expect, test } from "vite-plus/test";
import type { CardPlace } from "../missions";
import { agentItem, toolItem, turnEndItem, userItem } from "../test/timeline";
import { type Loaded, placeCards, type PlacedRow } from "./card-places";
import { conversationRows } from "./conversation-rows";
import type { ThreadsItem, TimelineItem } from "./model";

const modes = ["Minimal", "Balanced", "Full"] as const;
const turn = { model: null, effort: null };
const mention = (id: string) => ({ id, session: null, title: id });

type Make = (seq: number, time: number) => TimelineItem;
const asks: Make = (seq, time) => userItem(seq, "Ask", { turn, time });
const steers: Make = (seq, time) => userItem(seq, "Also", { time });
const says =
  (text: string): Make =>
  (seq, time) =>
    agentItem(seq, text, { time });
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

const whole: Loaded = { hasOlder: false, hasNewer: false };

function words(row: PlacedRow): string | null {
  if (row.kind === "card") return `(${row.card.key}${row.isNamed ? ", named" : ""})`;
  if (row.kind === "news") return "news";
  if (row.kind !== "entry") return null;
  const { item } = row;
  if (item.kind === "threads") return "line";
  return item.kind === "agent" || item.kind === "user" ? item.text : null;
}

/** The rows in short words, without steps and ends of turns, and with news that follows news left out. */
function show(
  { items, cards }: ReturnType<typeof build>,
  mode: (typeof modes)[number],
  loaded = whole,
) {
  const rows = placeCards(conversationRows({ items, mode, active: false }), cards, loaded);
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
  loaded?: Partial<Loaded>;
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
];

describe.each(modes)("in the mode %s", (mode) => {
  test.each(cases)("$name", ({ items, rows, minimal, loaded }) => {
    expect(show(build(items), mode, { ...whole, ...loaded })).toEqual(
      mode === "Minimal" ? (minimal ?? rows) : rows,
    );
  });
});

test("without a card the very same rows come back", () => {
  const { items } = build([asks, says("One."), news("A"), says("Two.")]);
  const rows = conversationRows({ items, mode: "Balanced", active: false });
  expect(placeCards(rows, [], whole)).toBe(rows);
  const cards = [{ ...answered.card, thread: "C", at: 1 }];
  expect(placeCards(rows, cards, { hasOlder: true, hasNewer: false })).toBe(rows);
});

test("a card that comes leaves every other row the same object", () => {
  const { items, cards } = build([asks, says("One."), card, asks, says("Two.")]);
  const rows = conversationRows({ items, mode: "Balanced", active: false });
  const placed = placeCards(rows, cards, whole).filter((row) => row.kind !== "card");
  expect(placed.length).toBe(rows.length);
  expect(placed.every((row, index) => row === rows[index])).toBe(true);
});
