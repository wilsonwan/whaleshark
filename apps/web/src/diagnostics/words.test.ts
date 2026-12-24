import { expect, test } from "vite-plus/test";
import type { Finding } from "@whaleshark/protocol";
import { columnName, findingLine, partsText } from "./words";

const at = (day: number, hour: number, minute = 0) =>
  new Date(2026, 2, day, hour, minute).getTime();
const now = at(12, 14, 30);
const facts = { compared: true, from: at(6, 0) };

const failed: Extract<Finding, { kind: "failed" }> = {
  kind: "failed",
  title: "Git push failed 6 times",
  why: "new",
  count: 6,
  before: 0,
  first: at(11, 9),
  last: at(12, 14, 2),
  ask: "",
};
const slower: Extract<Finding, { kind: "slower" }> = {
  kind: "slower",
  title: "Starting a session takes 2.6 times as long",
  part: "usual",
  now: 3400,
  before: 1300,
  ask: "",
};

test.each([
  [failed, "New since yesterday, last at 14:02"],
  [{ ...failed, count: 1 }, "New, at 14:02"],
  [
    { ...failed, cause: "The disk is full" },
    "New since yesterday, last at 14:02. The disk is full",
  ],
  [{ ...failed, why: "more", before: 1 }, "Once in the 7 days before, last at 14:02"],
  [{ ...failed, why: "server", count: 1, last: at(10, 8) }, "On Tuesday at 08:00"],
  [{ ...failed, why: "server" }, "First yesterday at 09:00, last at 14:02"],
  [slower, "Usually 3.4 s, was 1.3 s in the 7 days before"],
  [{ ...slower, since: at(10, 0) }, "Usually 3.4 s since Tuesday, was 1.3 s"],
  [
    { ...slower, part: "slow_end" },
    "1 in 20 takes longer than 3.4 s, was 1.3 s in the 7 days before",
  ],
] as [Finding, string][])("a finding says since when (%#)", (finding, line) => {
  expect(findingLine(finding, "week", facts, now)).toBe(line);
});

test("without days to compare with, nothing is called new", () => {
  expect(findingLine(failed, "week", { ...facts, compared: false }, now)).toBe(
    "First yesterday at 09:00, last at 14:02",
  );
});

test("since the update, a slower one names the day of the update", () => {
  expect(findingLine(slower, "update", { compared: true, from: at(10, 11) }, now)).toBe(
    "Usually 3.4 s, was 1.3 s before the update on Tuesday",
  );
});

test("columns and parts have their words", () => {
  expect(columnName(at(10, 0), false)).toBe("Tue");
  expect(columnName(at(10, 0), false, true)).toBe("Tuesday 10 Mar");
  expect(columnName(at(10, 9), true)).toBe("09:00");
  expect(partsText({ person: 21 * 60_000, tests: 250_000 })).toBe(
    "Tests 4 min 10 s, Waited for you 21 min",
  );
  expect(partsText({})).toBe("Nothing");
});
