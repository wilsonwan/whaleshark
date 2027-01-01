import { expect, test } from "vite-plus/test";
import { agentItem, toolItem, turnEndItem, userItem } from "../test/timeline";
import { conversationRows, type ConversationParts, withTurnWork } from "./conversation-rows";
import { emptyTimeline, mergeTimeline } from "./merge";
import { reportFolds, withReports } from "./report-folds";
import type { ThreadsItem, TimelineItem } from "./model";
import type { Mode } from "./reader";
import type { TimelineRow } from "./work";

const modes = ["Minimal", "Balanced", "Full"] as const;
const mention = (title: string) => ({ id: title, session: null, title });

let place = 0;
type Make = (seq: number) => TimelineItem;
const turn = { model: null, effort: null };
const asks: Make = (seq) => userItem(seq, "Ask", { turn });
const steers: Make = (seq) => userItem(seq, "Also", { continuesTurn: true });
const says =
  (text: string, streaming = false): Make =>
  (seq) =>
    agentItem(seq, text, { streaming });
const works: Make = (seq) =>
  toolItem(seq, { kind: "command", command: "ls", output: "", exitCode: 0 } as never);
const ends =
  (outcome: "stopped" | "failed" = "stopped"): Make =>
  (seq) =>
    turnEndItem(seq, outcome);
const about =
  (act: string, ...titles: string[]): Make =>
  (seq) =>
    ({
      id: `i${seq}`,
      kind: "threads",
      seq,
      rev: seq,
      time: 1,
      act,
      threads: titles.map(mention),
    }) as ThreadsItem;
const news =
  (...titles: string[]): Make =>
  (seq) =>
    userItem(seq, "News", {
      turn,
      automatic: "mission",
      news: {
        reported: titles.length,
        merged: 0,
        decided: 0,
        ...(titles.length && { threads: titles.map(mention) }),
      },
    });
const itemsOf = (makes: readonly Make[]) => makes.map((make) => make(++place));

const named = (notes: readonly { act: string; thread: { title: string } }[] = []) =>
  notes.map(({ act, thread }) => `${act} ${thread.title}`).join(", ");

/** Each row in short words: what stands above a sentence, the sentence, and what is below it. */
function words(row: TimelineRow): string {
  if (row.kind === "news")
    return `${row.leads ? "leads" : "news"} [${named(row.notes)}]${row.rows.length > 1 ? " +" + (row.rows.length - 1) : ""}`;
  if (row.kind !== "entry") return row.kind;
  const { item, above, below, suggested } = row;
  if (item.kind === "threads") return `alone ${item.act} ${item.threads[0]!.title}`;
  const text = item.kind === "agent" || item.kind === "user" ? item.text : item.kind;
  return `${above ? `[${named(above)}] ` : ""}${text}${below ? ` [${named(below)}]` : ""}${suggested ? ` (${suggested.map(({ threads }) => threads.map(({ title }) => title).join("+")).join(", ")})` : ""}`;
}

const show = (items: readonly TimelineItem[], mode: Mode, more: Partial<ConversationParts> = {}) =>
  conversationRows({ items, mode, active: false, ...more }).map(words);

interface Case {
  name: string;
  items: Make[];
  /** Without the steps, in the reader modes that show every sentence. */
  rows: string[];
  /** In the mode that shows only the last sentence of a turn. */
  minimal?: string[];
}

const cases: Case[] = [
  {
    name: "a thread hangs below the sentence that came before it",
    items: [asks, says("One."), about("started", "A"), ends()],
    rows: ["Ask", "One. [started A]"],
  },
  {
    name: "a thread that started first hangs below the sentence after it",
    items: [asks, about("started", "A"), works, says("One."), ends()],
    rows: ["Ask", "One. [started A]"],
  },
  {
    name: "several starts stand below one sentence in their order, and each thread once",
    items: [
      asks,
      says("One."),
      about("started", "A", "B"),
      works,
      about("started", "C"),
      about("started", "A"),
    ],
    rows: ["Ask", "One. [started A, started B, started C]"],
    minimal: ["Ask", "alone started A", "alone started C", "alone started A"],
  },
  {
    name: "a card with suggestions stands below the sentence before it",
    items: [asks, says("One."), about("suggested", "A", "B"), ends()],
    rows: ["Ask", "One. (A+B)"],
  },
  {
    name: "a card that came first stands below the sentence after it",
    items: [asks, about("suggested", "A"), works, says("One."), ends()],
    rows: ["Ask", "One. (A)"],
  },
  {
    name: "a card without a sentence in its turn stands where it is",
    items: [asks, says("One."), ends(), asks, about("suggested", "A"), ends(), asks, says("Two.")],
    rows: ["Ask", "One.", "Ask", "alone suggested A", "Ask", "Two."],
  },
  {
    name: "cards stay apart from the lines of the same sentence, and from each other",
    items: [
      asks,
      says("One."),
      about("suggested", "A"),
      about("started", "B"),
      about("suggested", "A", "C"),
    ],
    rows: ["Ask", "One. [started B] (A, A+C)"],
  },
  {
    name: "a start after a message sent into the turn hangs where it was announced",
    items: [asks, says("One."), about("started", "A"), steers, about("started", "B"), says("Two.")],
    rows: ["Ask", "One. [started A, started B]", "Also", "Two."],
    minimal: ["Ask", "Also", "Two. [started A, started B]"],
  },
  {
    name: "a start after a sentence that followed the sent message hangs below that one",
    items: [asks, says("One."), steers, says("Two."), about("started", "A")],
    rows: ["Ask", "One.", "Also", "Two. [started A]"],
    minimal: ["Ask", "Also", "Two. [started A]"],
  },
  {
    name: "a start in the next turn does not hang on a sentence of the last one",
    items: [asks, says("One."), ends(), asks, about("started", "A"), ends(), asks, says("Two.")],
    rows: ["Ask", "One.", "Ask", "alone started A", "Ask", "Two."],
  },
  {
    name: "without a sentence the line stands where it is",
    items: [asks, about("sent", "A"), about("started", "B"), ends()],
    rows: ["Ask", "alone sent A", "alone started B"],
  },
  {
    name: "an empty sentence is none",
    items: [asks, says(" "), about("started", "A"), says("One.")],
    rows: ["Ask", " ", "One. [started A]"],
    minimal: ["Ask", "One. [started A]"],
  },
  {
    name: "a message to a thread stands above the sentence before it",
    items: [asks, says("One."), about("sent", "A"), says("Two.")],
    rows: ["Ask", "[sent A] One.", "Two."],
    minimal: ["Ask", "[sent A] Two."],
  },
  {
    name: "a message to a thread stands above the sentence after it when there is none before",
    items: [asks, about("sent", "A"), says("One.")],
    rows: ["Ask", "[sent A] One."],
  },
  {
    name: "a message to a thread does not go back over a message of the person",
    items: [asks, says("One."), steers, about("sent", "A"), says("Two.")],
    rows: ["Ask", "One.", "Also", "[sent A] Two."],
    minimal: ["Ask", "Also", "[sent A] Two."],
  },
  {
    name: "several messages to threads are above one sentence, each thread once",
    items: [asks, about("sent", "A"), about("sent", "B"), about("sent", "A"), says("One.")],
    rows: ["Ask", "[sent A, sent B] One."],
  },
  {
    name: "a message sent after news stands above the next sentence",
    items: [news("A"), says("One."), about("sent", "B"), says("Two.")],
    rows: ["leads [news A]", "One.", "[sent B] Two."],
    minimal: ["leads [news A, sent B]", "Two."],
  },
  {
    name: "a message sent after news and its only sentence stands alone",
    items: [news("A"), says("One."), about("sent", "B")],
    rows: ["leads [news A]", "One.", "alone sent B"],
  },
  {
    name: "a message sent before the first sentence joins the news above it",
    items: [news("A"), about("sent", "B", "A"), says("One.")],
    rows: ["leads [news A, sent B]", "One."],
  },
  {
    name: "news without threads stays apart from the line above the sentence",
    items: [news(), about("sent", "B"), says("One.")],
    rows: ["news []", "[sent B] One."],
  },
  {
    name: "news stays quiet while no sentence follows",
    items: [news("A", "B"), ends(), asks],
    rows: ["news [news A, news B]", "Ask"],
  },
  {
    name: "an unknown word keeps its place",
    items: [asks, says("One."), about("put-aside", "A"), says("Two.")],
    rows: ["Ask", "One.", "alone put-aside A", "Two."],
    minimal: ["Ask", "alone put-aside A", "Two."],
  },
  {
    name: "a word that every object knows keeps its place",
    items: [asks, says("One."), about("constructor", "A")],
    rows: ["Ask", "One.", "alone constructor A"],
  },
];

for (const { name, items: makes, rows, minimal = rows } of cases)
  test(name, () => {
    const items = itemsOf(makes);
    const isStep = (word: string) => ["tool", "work", "files", "turn-end"].includes(word);
    for (const mode of modes) {
      const shown = show(items, mode).filter((word) => !isStep(word));
      expect(
        shown.map((word) => word.replace(/ \+\d+$/, "")),
        mode,
      ).toEqual(mode === "Minimal" ? minimal : rows);
    }
  });

test("a failed turn in between ends the search", () => {
  const items = itemsOf([asks, says("One."), ends("failed"), about("started", "A"), says("Two.")]);
  for (const mode of modes)
    expect(show(items, mode)).toEqual(["Ask", "One.", "turn-end", "Two. [started A]"]);
});

test("a line that moved away does not cut the steps in two", () => {
  const items = itemsOf([asks, says("One."), works, works, about("started", "A"), works, works]);
  expect(show(items, "Balanced")).toEqual(["Ask", "One. [started A]", "work"]);
  const run = itemsOf([news("A"), works, about("sent", "B"), works, says("One.")]);
  expect(show(run, "Balanced")).toEqual(["leads [news A, sent B] +1", "One."]);
});

test("runs of news are one row only where the reader joins them", () => {
  const items = itemsOf([news("A", "B"), works, news("B", "C"), says("One.")]);
  expect(show(items, "Balanced")).toEqual(["leads [news A, news B, news C] +2", "One."]);
  expect(show(items, "Full")).toEqual([
    "news [news A, news B]",
    "tool",
    "leads [news B, news C]",
    "One.",
  ]);
  expect(show(items, "Minimal")).toEqual([
    "news [news A, news B]",
    "leads [news B, news C]",
    "One.",
  ]);
});

test("Minimal keeps imported questions separate before a marked turn with a follow-up", () => {
  const imported: Make = (seq) => userItem(seq, "Imported", { time: 0 });
  const items = itemsOf([
    imported,
    works,
    says("First."),
    imported,
    works,
    says("Second."),
    asks,
    works,
    says("Checking."),
    steers,
    works,
    says("Done."),
  ]);
  const read = (active: boolean) =>
    withTurnWork(conversationRows({ items, mode: "Minimal", active }), items);
  const history = ["Imported", "work", "First.", "Imported", "work", "Second."];
  expect(read(true).map(words)).toEqual([...history, "Ask", "Also", "work"]);
  const rows = read(false);
  expect(rows.map(words)).toEqual([...history, "Ask", "Also", "work", "Done."]);
  expect(rows.filter((row) => row.kind === "work").map((row) => row.steps)).toMatchObject([
    [{ item: items[1] }],
    [{ item: items[4] }],
    [{ item: items[7] }, { item: items[10] }],
  ]);
  const from = 5;
  const folded = conversationRows({ items: items.slice(from), mode: "Minimal", active: false });
  expect(withTurnWork(folded, items, from)[0]).toMatchObject({ steps: [{ item: items[4] }] });
});

test("Minimal keeps an earlier answer when a question on a partial page needs no work", () => {
  const question: Make = (seq) => userItem(seq, "Next", { time: 0 });
  const items = itemsOf([works, says("First."), question, says("Second.")]);
  const rows = conversationRows({ items, mode: "Minimal", active: false });
  expect(withTurnWork(rows, items).map(words)).toEqual(["work", "First.", "Next", "Second."]);
});

test("Minimal puts the work before every part of a split closing answer", () => {
  const items = itemsOf([
    asks,
    says("Looking"),
    says(" it up."),
    works,
    says("The"),
    says(" river"),
    says(" is wide."),
  ]);
  const read = (active: boolean, rested = -1) =>
    withTurnWork(conversationRows({ items, mode: "Minimal", active, rested }), items);
  expect(read(true).map(words)).toEqual(["Ask", "work"]);
  for (const rows of [read(false), read(true, items.at(-1)!.seq)]) {
    expect(rows.map(words)).toEqual(["Ask", "work", "The", " river", " is wide."]);
    expect(rows.slice(2).map((row) => row.kind === "entry" && row.item)).toEqual(items.slice(4));
    expect(rows.filter((row) => row.kind === "entry" && row.closing)).toMatchObject([
      { item: items.at(-1) },
    ]);
  }
});

test("a correction keeps its steps while the next request keeps the title as an answer", () => {
  const items = itemsOf([
    (seq) => userItem(seq, "Find the title"),
    works,
    says("Reading the catalogue"),
    (seq) => userItem(seq, "Exclude the preface", { continuesTurn: true }),
    works,
    says("Crossing the river"),
    (seq) => userItem(seq, "Find the author"),
    works,
    says("Robin"),
  ]);
  for (const page of [items.slice(1), items]) {
    const rows = conversationRows({ items: page, mode: "Minimal", active: false });
    const shown = withTurnWork(rows, page);
    expect(shown.map(words)).toEqual([
      ...(page === items ? ["Find the title"] : []),
      "Exclude the preface",
      "work",
      "Crossing the river",
      "Find the author",
      "work",
      "Robin",
    ]);
    expect(shown.filter((row) => row.kind === "work")).toMatchObject([
      { steps: [{ item: items[1] }, { item: items[4] }] },
      { steps: [{ item: items[7] }] },
    ]);
  }
});

test("without a continuation mark every user message preserves the preceding answer", () => {
  const next: Make = (seq) => userItem(seq, "Skip the header");
  const items = itemsOf([asks, works, says("Checking the total"), next, works, says("Twelve")]);
  for (const page of [items.slice(1), items]) {
    const rows = conversationRows({ items: page, mode: "Minimal", active: false });
    expect(withTurnWork(rows, page).map(words)).toEqual([
      ...(page === items ? ["Ask"] : []),
      "work",
      "Checking the total",
      "Skip the header",
      "work",
      "Twelve",
    ]);
  }
});

test("Minimal keeps a message sent during work in the turn it steers", () => {
  const items = itemsOf([asks, works, says("Checking."), steers, works, says("Done.")]);
  const read = (active: boolean) =>
    withTurnWork(conversationRows({ items, mode: "Minimal", active }), items);
  expect(read(true).map(words)).toEqual(["Ask", "Also", "work"]);
  const finished = read(false);
  expect(finished.map(words)).toEqual(["Ask", "Also", "work", "Done."]);
  expect(finished[2]).toMatchObject({ steps: [{ item: items[1] }, { item: items[4] }] });
  expect(show(items, "Minimal", { revealed: items[2]!.id })).toEqual([
    "Ask",
    "Checking.",
    "Also",
    "Done.",
  ]);
});

test("stopping just after steering leaves the work after the message without a closing answer", () => {
  const items = itemsOf([asks, works, says("Checking."), steers, ends()]);
  const rows = conversationRows({ items, mode: "Minimal", active: false });
  expect(withTurnWork(rows, items).map(words)).toEqual(["Ask", "Also", "work", "turn-end"]);
});

test("an answer after midnight opens the same turn's steps from the folded day", () => {
  const items = itemsOf([
    asks,
    works,
    says("Earlier."),
    asks,
    works,
    says("Update."),
    steers,
    works,
    says("Done."),
  ]);
  const from = items.length - 1;
  const shown = conversationRows({ items: items.slice(from), mode: "Minimal", active: false });
  const rows = withTurnWork(shown, items, from);
  expect(rows.map(words)).toEqual(["work", "Done."]);
  expect(rows[0]).toMatchObject({ steps: [{ item: items[4] }, { item: items[7] }] });
});

test("a time between news and a sentence keeps them apart", () => {
  const items = itemsOf([news("A"), about("sent", "B"), says("One.")]).map((item, index) => ({
    ...item,
    time: 1 + index * 60 * 60 * 1000,
  }));
  const moments = { earlier: [], hasOlder: false, seen: null };
  expect(show(items, "Balanced", { moments })).toEqual(["news [news A]", "[sent B] One."]);
});

test("a sentence keeps its lines while it grows and when others follow", () => {
  const first = itemsOf([asks, about("started", "A"), says("O", true)]);
  const parts = { active: true };
  expect(show(first, "Balanced", parts)).toEqual(["Ask", "O [started A]"]);
  const grown = first.map((item) => (item.kind === "agent" ? { ...item, text: "One." } : item));
  const later = [...grown, ...itemsOf([says("Two."), about("started", "B"), says("Three.")])];
  expect(show(later, "Balanced", parts)).toEqual([
    "Ask",
    "One. [started A]",
    "Two. [started B]",
    "Three.",
  ]);
});

test("a line whose sentence is not on the page stands alone until that comes", () => {
  const items = itemsOf([asks, says("One."), about("started", "A"), ends()]);
  expect(show(items.slice(2), "Balanced")).toEqual(["alone started A", "turn-end"]);
  expect(show(items, "Balanced")).toEqual(["Ask", "One. [started A]", "turn-end"]);
});

test("the numbers of the rows rise, also when lines moved", () => {
  const items = itemsOf([
    asks,
    about("started", "A"),
    works,
    says("One."),
    news("A"),
    about("sent", "B"),
    says("Two."),
    about("started", "C"),
  ]);
  for (const mode of modes) {
    const seqs = conversationRows({ items, mode, active: false }).flatMap((row) =>
      row.kind === "entry"
        ? [row.item.seq]
        : row.kind === "news" && row.rows[0]?.kind === "entry"
          ? [row.rows[0].item.seq]
          : [],
    );
    expect(seqs).toEqual(seqs.toSorted((a, b) => a - b));
    expect(new Set(seqs).size).toBe(seqs.length);
  }
});

const watch: Make = (seq) =>
  userItem(seq, "Checks passed", { turn, automatic: "watch", automaticId: "23" });
const report: Make = (seq) =>
  userItem(seq, 'Subagent "Build" (child) ended its turn: ready', {
    turn,
    from: { session: "000000000001/child" },
  });

test("short reports fold together across sources, keeping the last answer and every original row", () => {
  const items = itemsOf([
    report,
    works,
    says("First"),
    watch,
    says("Second"),
    report,
    says("Last"),
  ]);
  const folds = reportFolds(items, false);
  expect(folds).toEqual([
    { first: items[0], before: items[5]!.seq, ids: [items[0]!.id, items[3]!.id] },
  ]);
  for (const mode of ["Minimal", "Balanced"] as const) {
    const read = conversationRows({ items, mode, active: false });
    const rows = mode === "Minimal" ? withTurnWork(read, items) : read;
    const closed = withReports(rows, folds, new Set());
    expect(closed).toEqual([
      expect.objectContaining({ kind: "reports", count: 2, open: false }),
      ...rows.slice(-2),
    ]);
    expect(withReports(rows, folds, new Set([items[0]!.id])).slice(1)).toEqual(rows);
  }
});

test("a long replacement stays visible and adjacent fragments share the 200 point allowance", () => {
  const items = itemsOf([
    watch,
    says("  " + "🐟".repeat(199)),
    says("a "),
    watch,
    says("🐟".repeat(200)),
    says("b"),
    report,
    says("Ready"),
  ]);
  expect(reportFolds(items, false)).toEqual([
    { first: items[0], before: items[3]!.seq, ids: [items[0]!.id] },
  ]);
});

test("personal replies, corrections, requests, failed work and uncertain origins separate runs", () => {
  const from = { session: "child" };
  const other =
    (text: string, extra = {}) =>
    (seq: number) =>
      userItem(seq, text, { turn, from, ...extra });
  for (const middle of [
    [asks, says("Starting"), steers, says("My answer")],
    [report, says("Starting"), steers, says("After correction")],
    [other('Subagent "Build" (child) is waiting for an answer to question q'), says("Question")],
    [other('Session "Build" (child) ended its turn: ready'), says("Independent")],
    [other('Subagent "Build" (child) ended its turn: ready', { forwarded: {} }), says("Forwarded")],
    [
      (seq: number) => userItem(seq, "From watch", { automatic: "watch", automaticId: "01", turn }),
      says("Bad number"),
    ],
    [
      (seq: number) => userItem(seq, "From watch", { automatic: "watch", automaticId: "23" }),
      says("No turn"),
    ],
    [watch, says("Stopped"), ends()],
    [watch, says("Failure"), ends("failed")],
    [watch, says("Interrupted"), (seq: number) => turnEndItem(seq, "interrupted")],
    [
      watch,
      (seq: number) =>
        toolItem(seq, { kind: "command", command: "check", output: null, exitCode: 1 }),
      says("Failed"),
    ],
    [report, says("In progress", true)],
    [watch, says(" ")],
    [watch, works],
  ]) {
    const items = itemsOf([report, says("One"), ...middle, watch, says("Three")]);
    expect(reportFolds(items, false)).toEqual([]);
  }
});

test("a gap or an unfinished last turn cannot supply a replacement", () => {
  const items = itemsOf([watch, says("First"), watch, says("Working")]);
  expect(reportFolds(items, true)).toEqual([]);
  expect(reportFolds(items, false, items[3]!.seq)).toEqual([]);
  expect(reportFolds(items, false)).toHaveLength(1);
});

test("another computer's subagent must match its sender and report format", () => {
  const from = { session: "local/away-for:12345678-1234-1234-1234-123456789012:child" };
  const fromAway = (text: string) =>
    reportFolds([userItem(1, text, { turn, from }), agentItem(2), watch(3), agentItem(4)], false);
  expect(fromAway('Subagent "Run" (child) on Desk ended its turn: done.')).toHaveLength(1);
  expect(
    fromAway('Subagent "Run" (child) on Desk is waiting for an answer to question q.'),
  ).toEqual([]);
  expect(fromAway('Subagent "Run" (other) on Desk ended its turn: done.')).toEqual([]);
});

test("reports are reconsidered when the page between a search result and the live tail arrives", () => {
  const items = [watch(1), agentItem(2), watch(3), agentItem(4), report(8), agentItem(9)];
  const page = { hasOlder: false };
  const held = mergeTimeline(emptyTimeline, items, page, { before: 5, tail: 8 });
  expect(reportFolds(held.items, !!held.gap)).toEqual([]);
  const filled = mergeTimeline(held, [agentItem(5)], page, null);
  expect(reportFolds(filled.items, !!filled.gap)).toEqual([
    { first: items[0], before: 8, ids: [items[0]!.id, items[2]!.id] },
  ]);
});

test("a notice, agent switch or session move separates reports", () => {
  const fields = { id: "boundary", seq: 3, rev: 3, time: 0 };
  const boundaries: TimelineItem[] = [
    {
      ...fields,
      kind: "notice",
      startsTurn: true,
      text: 'Subagent "Build" (child) ended its turn: ready',
    },
    {
      ...fields,
      kind: "agent-switch",
      from: { id: "one", name: "One" },
      to: { id: "two", name: "Two" },
      handover: "Continue",
      leftOut: 0,
    },
    {
      ...fields,
      kind: "session-move",
      direction: "to",
      computer: "12345678-1234-1234-1234-123456789012",
      name: "Desk",
      session: "another",
      code: false,
    },
  ];
  for (const boundary of boundaries) {
    expect(reportFolds([watch(1), agentItem(2), boundary, report(4), agentItem(5)], false)).toEqual(
      [],
    );
  }
});
