import type { NewsFile } from "@whaleshark/protocol";
import { describe, expect, test } from "vite-plus/test";
import type { CardPlace } from "../missions";
import { agentItem, toolItem, turnEndItem, userItem } from "../test/timeline";
import { placeCards, type PlacedRow } from "./card-places";
import { conversationRows } from "./conversation-rows";
import { createRowKeeper } from "./keep-rows";
import { madeFiles } from "./made-files";
import type { ThreadsItem, TimelineItem } from "./model";
import { createRestReader } from "./rest";
import { createRowGrouper } from "./row-groups";

const modes = ["Minimal", "Balanced", "Full"] as const;
const turn = { model: null, effort: null };

type Make = (seq: number) => TimelineItem;
const asks: Make = (seq) => userItem(seq, "Ask", { turn });
const steers: Make = (seq) => userItem(seq, "Also", { continuesTurn: true });
const says =
  (text: string): Make =>
  (seq) =>
    agentItem(seq, text);
const works: Make = (seq) =>
  toolItem(seq, { kind: "command", command: "ls", output: "", exitCode: 0 } as never);
const ends =
  (outcome: "stopped" | "failed" | "interrupted"): Make =>
  (seq) =>
    turnEndItem(seq, outcome);
const starts: Make = (seq) =>
  ({
    id: `i${seq}`,
    kind: "threads",
    seq,
    rev: seq,
    time: 1,
    act: "started",
    threads: [{ id: "New", session: null, title: "New" }],
  }) as ThreadsItem;

/** A file as `thread/path`, with `~` before one that was only changed. */
function fileOf(name: string): NewsFile {
  const [thread, path] = name.replace("~", "").split("/") as [string, string];
  const change = name.startsWith("~") ? "modified" : "added";
  return { thread, session: thread, path, change, size: 1, mediaType: null };
}
const news =
  (files: string[], moreFiles?: number): Make =>
  (seq) =>
    userItem(seq, "News", {
      turn,
      automatic: "mission",
      news: {
        reported: 1,
        merged: 0,
        decided: 0,
        threads: ["A", "B"].map((id) => ({ id, session: id, title: `Thread ${id}` })),
        ...(files.length && { files: files.map(fileOf) }),
        ...(moreFiles && { moreFiles }),
      },
    });
const itemsOf = (makes: readonly Make[]) => makes.map((make, index) => make(index + 1));

function words(row: PlacedRow): string | null {
  if (row.kind === "made") {
    const names = row.files.map(
      ({ file, title }) =>
        `${file.change === "added" ? "" : "~"}${title.replace("Thread ", "")}/${file.path}`,
    );
    return `{${names.join(" ")}${row.more ? ` +${row.more}` : ""}}`;
  }
  if (row.kind === "card") return "(card)";
  if (row.kind !== "entry" || row.item.kind !== "agent") return null;
  return row.item.text;
}

interface Case {
  name: string;
  items: Make[];
  isRunning?: true;
  hasNewer?: true;
  /** What the coordinator says, and the files. */
  rows: string[];
  /** Where only the last sentence of a turn is shown. */
  minimal?: string[];
}

const cases: Case[] = [
  {
    name: "files stand under the message about the threads",
    items: [asks, says("On it."), news(["A/a", "B/b"], 5), works, says("Done.")],
    rows: ["On it.", "Done.", "{A/a B/b +5}"],
  },
  {
    name: "a turn that still runs shows none yet",
    items: [asks, says("On it."), news(["A/a"]), says("Done.")],
    isRunning: true,
    rows: ["On it.", "Done."],
    minimal: ["On it."],
  },
  {
    name: "a turn whose end is not loaded shows none",
    items: [news(["A/a"]), says("Done.")],
    hasNewer: true,
    rows: ["Done."],
  },
  {
    name: "a turn before the running one keeps its files",
    items: [news(["A/a"]), says("Done."), asks, says("Well.")],
    isRunning: true,
    rows: ["Done.", "{A/a}", "Well."],
    minimal: ["Done.", "{A/a}"],
  },
  {
    name: "of several messages in a turn the last one has the files",
    items: [news(["A/a"]), says("One."), works, says("Two.")],
    rows: ["One.", "Two.", "{A/a}"],
    minimal: ["Two.", "{A/a}"],
  },
  {
    name: "a message that the mode leaves out takes its files along",
    items: [news(["A/a"]), says("Done."), works],
    rows: ["Done.", "{A/a}"],
    minimal: [],
  },
  {
    name: "a message sent into the turn does not end it",
    items: [news(["A/a"]), says("One."), steers, says("Two.")],
    rows: ["One.", "Two.", "{A/a}"],
    minimal: ["Two.", "{A/a}"],
  },
  {
    name: "the threads that started with the message stay with it",
    items: [news(["A/a"]), says("Done."), starts],
    rows: ["Done.", "{A/a}"],
  },
  {
    name: "a silent turn keeps its files for the next one with words",
    items: [news(["A/a"], 2), works, news(["B/b"], 3), says("Both.")],
    rows: ["Both.", "{A/a B/b +5}"],
  },
  {
    name: "a silent turn alone shows nothing",
    items: [news(["A/a"]), works],
    rows: [],
  },
  ...(["failed", "stopped", "interrupted"] as const).map((outcome) => ({
    name: `a turn that was ${outcome} shows none, and its repetition each file once`,
    items: [
      news(["A/a"], 2),
      says("I look."),
      ends(outcome),
      asks,
      says("An answer."),
      news(["A/a", "B/b"], 2),
      says("Both."),
    ],
    rows: ["I look.", "An answer.", "Both.", "{A/a B/b +2}"],
  })),
  {
    name: "an answer to the person gets none",
    items: [news(["A/a"]), says("Done."), asks, says("Yes.")],
    rows: ["Done.", "{A/a}", "Yes."],
  },
  {
    name: "a file that is told twice stands once, by what was said last",
    items: [news(["A/a", "A/b"]), works, news(["~A/a"]), says("Done.")],
    rows: ["Done.", "{~A/a A/b}"],
  },
  {
    name: "a file changes again in a later turn",
    items: [news(["A/a"]), says("Made."), news(["~A/a"]), says("Changed.")],
    rows: ["Made.", "{A/a}", "Changed.", "{~A/a}"],
  },
  {
    name: "without the news on the page the message stands alone",
    items: [works, says("Done."), news(["B/b"]), says("More.")],
    rows: ["Done.", "More.", "{B/b}"],
  },
  {
    name: "news without files brings none",
    items: [news([]), says("Done.")],
    rows: ["Done."],
  },
];

const madeOf = ({ isRunning, hasNewer }: Partial<Case>, items: readonly TimelineItem[]) =>
  madeFiles(items, createRestReader()(items, { isActive: !!isRunning, hasNewer: !!hasNewer }));

describe.each(modes)("in %s", (mode) => {
  test.each(cases)("$name", ({ items: makes, rows, minimal, ...where }) => {
    const items = itemsOf(makes);
    const made = madeOf(where, items);
    const all = conversationRows({ items, mode, active: !!where.isRunning, made });
    expect(all.map(words).filter((word) => word !== null)).toEqual(
      mode === "Minimal" ? (minimal ?? rows) : rows,
    );
  });
});

test("files that are shown stay while the next turn begins", () => {
  const restOf = createRestReader();
  const items = itemsOf([news(["A/a"]), says("Done.")]);
  const at = (isActive: boolean, given: readonly TimelineItem[] = items) => [
    ...madeFiles(given, restOf(given, { isActive, hasNewer: false })).keys(),
  ];
  expect(at(true)).toEqual([]);
  expect(at(false)).toEqual(["i2"]);
  expect(at(true)).toEqual(["i2"]);
  expect(at(true, [...items, asks(3)])).toEqual(["i2"]);
});

test("a question card stands after the files", () => {
  const items = itemsOf([news(["A/a"]), says("Done."), asks, says("Yes.")]);
  const card: CardPlace = { key: "A", about: "request", thread: "A", isOpen: true, at: 0 };
  const rows = placeCards(
    conversationRows({ items, mode: "Balanced", active: false, made: madeOf({}, items) }),
    [card],
    { hasOlder: false, hasNewer: false, rested: Infinity },
  );
  expect(rows.map(words).filter((word) => word !== null)).toEqual([
    "Done.",
    "{A/a}",
    "(card)",
    "Yes.",
  ]);
});

test("the files stay the same row, in the group of their message", () => {
  const keep = createRowKeeper();
  const items = itemsOf([...Array.from({ length: 28 }, () => asks), news(["A/a"]), says("Done.")]);
  const rows = () =>
    keep(
      conversationRows({
        items,
        mode: "Balanced",
        active: false,
        made: madeFiles(items, Infinity),
      }),
    );
  const first = rows();
  expect(rows().at(-1)).toBe(first.at(-1));
  const group = createRowGrouper()(first).at(-1)!;
  expect(group.rows.slice(-2).map(({ kind }) => kind)).toEqual(["entry", "made"]);
});
