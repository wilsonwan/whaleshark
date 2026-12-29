import { expect, test } from "vite-plus/test";
import { listedProject } from "../test/listed-project";
import { cardWords, lasting, progressWords } from "./words";

const minute = 60_000;

test("a time that lasts is short", () => {
  expect([0, 6 * minute, 90 * minute, 24 * 60 * minute, 50 * 60 * minute].map(lasting)).toEqual([
    "just now",
    "6 min",
    "1 h",
    "1 day",
    "2 days",
  ]);
});

test("how far a project is, is said in finished threads", () => {
  expect(progressWords({ done: 14, total: 19 })).toBe("14 of 19 done");
  expect(progressWords({ done: 0, total: 0 })).toBe("No threads yet");
});

const now = 100 * 24 * 60 * minute;
const recent = { active: now - 5 * minute, createdAt: now - 60 * minute };
const reached = { ...listedProject("").data, state: "reached" as const };

const archivedPaused = { ...reached, archivedAt: 1, pausedAt: 5 };

test.each([
  ["nothing", {}, {}, "5m ago"],
  [
    "all at once",
    { needsYou: 2, working: 3, isCoordinating: true },
    {},
    "!2 for you · 3 working · 5m ago",
  ],
  ["only the coordinator works", { isCoordinating: true }, {}, "working · 5m ago"],
  ["the goal is reached", { data: reached }, {}, "Goal reached · 5m ago"],
  [
    "it is paused",
    { needsYou: 2, working: 3, data: { ...reached, pausedAt: 5 } },
    {},
    "!2 for you · Paused · 5m ago",
  ],
  ["it is archived and paused", { archivedAt: 1, data: archivedPaused }, {}, "Archived · 5m ago"],
  ["it is archived", { archivedAt: 1 }, {}, "Archived · 5m ago"],
  ["it is sorted by its creation", {}, { sort: "created" }, "1h ago"],
  [
    "there are several computers",
    { needsYou: 100 },
    { computer: "Forge" },
    "!100 for you · 5m ago · Forge",
  ],
] as const)("the line of a card when %s", (_, fields, how, expected) => {
  const project = listedProject("Shop", { ...recent, ...fields });
  const words = cardWords(project, { sort: "active", now, computer: undefined, ...how });
  expect(words.map(({ text, isCall }) => (isCall ? "!" : "") + text).join(" · ")).toBe(expected);
});
