import { expect, test } from "vite-plus/test";
import { methods } from "./methods.ts";
import { encodeMessage } from "./messages.ts";

const range = methods["forge.log"];
const search = methods["forge.logSearch"];
const max = Number.MAX_SAFE_INTEGER;
const common = { target: { session: "s" }, job: "1".repeat(40) };
const page = { ...common, from: -max, count: 2000 };
const query = { ...common, text: "🌊".repeat(200) };

test("log requests require a canonical job id, a bounded literal or a non-zero signed range", () => {
  for (const job of [
    "",
    "0",
    "01",
    "1".repeat(41),
    "1\0",
    "1\n",
    "+1",
    "1/2",
    "https://example.test",
    23,
  ]) {
    expect(range.params.safeParse({ ...page, job }).success).toBe(false);
    expect(search.params.safeParse({ ...query, job }).success).toBe(false);
  }
  expect(range.params.parse(page)).toEqual(page);
  expect(search.params.parse(query)).toEqual(query);
  for (const from of [1, -1, max])
    expect(range.params.parse({ ...page, from, count: 1 }).from).toBe(from);
  for (const from of [0, 1.5, max + 1, -max - 1, undefined])
    expect(range.params.safeParse({ ...page, from }).success).toBe(false);
  for (const count of [0, 1.5, 2001, undefined])
    expect(range.params.safeParse({ ...page, count }).success).toBe(false);
  for (const text of ["", "ab\0c", query.text + "a"])
    expect(search.params.safeParse({ ...query, text }).success).toBe(false);
  expect(search.params.parse({ ...query, text: " " }).text).toBe(" ");
});

test("displayed line and match limits also apply to received replies", () => {
  const row = { line: max, time: max, text: "🌊".repeat(2000), cut: true };
  const result = { lines: [row], total: max, dropped: 0, complete: true, more: false };
  expect(range.result.parse(result)).toEqual(result);
  for (const change of [
    { line: 0 },
    { line: max + 1 },
    { time: -1 },
    { text: row.text + "x" },
    { text: "\r" },
    { cut: 1 },
  ])
    expect(range.result.safeParse({ ...result, lines: [{ ...row, ...change }] }).success).toBe(
      false,
    );
  const lines = Array(2000).fill({ ...row, text: "\t" });
  expect(range.result.safeParse({ ...result, lines }).success).toBe(true);
  expect(range.result.safeParse({ ...result, lines: [...lines, row] }).success).toBe(false);
  expect(range.result.safeParse({ ...result, lines: Array(140).fill(row) }).success).toBe(false);
  const matches = Array.from({ length: 200 }, (_, i) => max - 199 + i);
  const largest = search.result.parse({ matches, more: false });
  expect(new TextEncoder().encode(JSON.stringify(largest)).length).toBeLessThan(8192);
  expect(encodeMessage({ type: "reply", id: max, result: largest }).length).toBeLessThan(
    16 * 1024 * 1024,
  );
  for (const invalid of [[0], [max + 1], [1, ...matches]])
    expect(search.result.safeParse({ matches: invalid, more: false }).success).toBe(false);
});
