import { describe, expect, test } from "vite-plus/test";
import {
  canStart,
  type CardPage,
  type Known,
  lineOf,
  namedLater,
  newerWords,
  type Standing,
  standingOf,
  titleOf,
} from "./suggested";

const mention = { id: "a", session: null, title: "Then", about: "One line then" };
const item = { id: "card", time: 100, threads: [mention] };
const page = (fields: Partial<CardPage> = {}): CardPage => ({
  item,
  namedLater: new Set(),
  hasNewer: false,
  ...fields,
});
const named = (state: string, fields: object = {}) => ({
  state,
  session: null,
  title: "Now",
  about: "One line now",
  suggestion: { card: "card" },
  ...fields,
});
const part = (state = "next", session: string | null = null) => ({
  state,
  session,
  title: "Plan",
  note: "",
});
const desk = { computer: "3f1c2a90-7b64-4d15-9e02-5a8b6c7d1e2f", name: "Desk", session: null };
const later = page({ namedLater: new Set(["a"]) });

const cases: [string, Omit<Known, "isStarting"> & { isStarting?: true }, Standing, CardPage?][] = [
  ["a thread that a later card names", { named: named("suggested") }, "elsewhere", later],
  ["also when it has started", { named: named("idle", { session: "s" }) }, "elsewhere", later],
  [
    "a thread of another card, while messages after this one are not loaded",
    { named: named("suggested", { suggestion: { card: "other" } }) },
    "elsewhere",
    page({ hasNewer: true }),
  ],
  [
    "the same with everything loaded, as after going back to before the other card",
    { named: named("suggested", { suggestion: { card: "other" } }) },
    "open",
  ],
  [
    "a thread of no card, while messages after this one are not loaded",
    { named: named("suggested", { suggestion: { card: null } }) },
    "open",
    page({ hasNewer: true }),
  ],
  ["a thread with a session", { named: named("working", { session: "s" }) }, "started"],
  ["also when it is resolved", { named: named("resolved", { session: "s" }) }, "started"],
  ["also when it is archived", { named: named("archived", { session: "s" }) }, "started"],
  ["one that runs on another computer", { named: named("working", { on: desk }) }, "started"],
  ["also when it is resolved there", { named: named("resolved", { on: desk }) }, "started"],
  ["also when only the plan says so", { part: { ...part("working"), on: desk } }, "started"],
  ["a session that only the plan knows", { part: part("working", "s") }, "started"],
  [
    "a session wins over the start of this window",
    { named: named("working", { session: "s" }), isStarting: true },
    "started",
  ],
  [
    "a thread whose session is being made",
    { named: named("queued", { suggestion: { card: "card", starting: true } }) },
    "starting",
  ],
  ["a start of this window", { named: named("suggested"), isStarting: true }, "starting"],
  ["also in the line", { named: named("queued"), isStarting: true }, "starting"],
  ["a thread in the line", { named: named("queued") }, "waiting"],
  ["a thread that was put away", { named: named("archived") }, "put-away"],
  ["a thread that was resolved", { named: named("resolved") }, "resolved"],
  [
    "a start that only the plan knows",
    { part: { ...part("working"), note: "Getting started" } },
    "starting",
  ],
  [
    "a saved start note with an older server's explicit suggestion",
    { part: { ...part("working"), note: "Getting started" }, named: named("suggested") },
    "resolved",
  ],
  [
    "a confirmed start before the directory catches up",
    { part: { ...part("working"), starting: true }, named: named("suggested") },
    "starting",
  ],
  ["the same as the plan has it", { part: part("done") }, "resolved"],
  ["a deleted conversation in the plan", { part: part("checking") }, "resolved"],
  [
    "a deleted conversation that an older server calls a failed start",
    {
      part: part("working"),
      named: named("suggested", { suggestion: { card: "card", failed: true } }),
    },
    "resolved",
  ],
  [
    "a start in progress before the session exists",
    { part: part("working"), named: named("working") },
    "unknown",
  ],
  [
    "a start that failed",
    { named: named("suggested", { suggestion: { card: "card", failed: true } }) },
    "failed",
  ],
  ["a suggestion", { named: named("suggested") }, "open"],
  ["a state that this app does not know", { named: named("dreaming") }, "unknown"],
  ["a part that the directory does not name", { part: part(), readAt: 200 }, "open"],
  ["a thread that a newer plan does not have", { readAt: 200 }, "gone"],
  ["an item that came before its thread and the plan", { readAt: 99 }, "unknown"],
  ["nothing", {}, "unknown"],
];

describe("how a row stands", () => {
  test.each(cases)("%s", (_, { isStarting = false, ...known }, standing, on = page()) => {
    expect(standingOf("a", { ...known, isStarting }, on)).toBe(standing);
  });
});

test("only a suggestion and a start that failed count for the button", () => {
  const all: Standing[] = [
    "elsewhere",
    "started",
    "starting",
    "waiting",
    "put-away",
    "resolved",
    "failed",
    "open",
    "gone",
    "unknown",
  ];
  expect(all.filter(canStart)).toEqual(["failed", "open"]);
});

test("the title and the line are those of now, or else those of the item", () => {
  const now = { named: named("suggested"), isStarting: false };
  const before = { isStarting: false };
  expect([titleOf(now, mention), lineOf("open", now, mention)]).toEqual(["Now", "One line now"]);
  expect([titleOf(before, mention), lineOf("unknown", before, mention)]).toEqual([
    "Then",
    "One line then",
  ]);
  expect(titleOf({ part: part(), isStarting: false }, mention)).toBe("Plan");
  expect(lineOf("started", now, mention)).toBe("Started");
  const there = { named: named("working", { on: desk }), isStarting: false };
  expect(lineOf("started", there, mention)).toBe("On Desk · Started");
  expect(lineOf("waiting", now, mention)).toBe("Starts when there is room");
  expect(lineOf("failed", now, mention)).toBe("One line now");
});

test("a resolved thread from the list keeps its computer or its last note on the card", () => {
  const listed = { state: "resolved", session: null, title: "Tests" };
  const cardLine = (on: string | null, about: string) => {
    const known = { named: { ...listed, on, about }, isStarting: false };
    return lineOf(standingOf("a", known, page()), known, mention);
  };
  expect(cardLine("Desk", "On Desk, which is away")).toBe("On Desk, which is away · Started");
  expect(cardLine(null, "The order form is ready")).toBe("The order form is ready");
});

test("a card says what a newer one took", () => {
  expect(newerWords(["open", "started"])).toBeNull();
  expect(newerWords(["open", "elsewhere"])).toBe("The others are in a newer card below.");
  expect(newerWords(["started", "elsewhere"])).toBe("Replaced by a newer card below.");
  expect(newerWords(["elsewhere"])).toBe("Replaced by a newer card below.");
});

test("a thread belongs to the last card on the page that names it", () => {
  const card = (id: string, ...threads: string[]) => ({
    id,
    time: 1,
    threads: threads.map((one) => ({ ...mention, id: one })),
  });
  const found = namedLater([card("1", "a", "b"), card("2", "b", "c"), card("3", "c", "a")]);
  expect([...found].map(([id, threads]) => [id, [...threads]])).toEqual([
    ["3", []],
    ["2", ["c"]],
    ["1", ["a", "b"]],
  ]);
});
