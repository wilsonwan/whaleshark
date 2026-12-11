import { describe, expect, test } from "vite-plus/test";
import { TestClock } from "./engine-test-support.ts";
import { LineRateLimiter, LineReader } from "./output-lines.ts";

function read(chunks: string[]): { line: string; cut: boolean }[] {
  const lines: { line: string; cut: boolean }[] = [];
  const reader = new LineReader((line, cut) => lines.push({ line, cut }));
  for (const chunk of chunks) reader.push(chunk);
  reader.end();
  return lines;
}

describe("the line reader", () => {
  test("it splits at line feeds, across chunks", () => {
    expect(read(["one\ntw", "o\n\nthree"])).toEqual([
      { line: "one", cut: false },
      { line: "two", cut: false },
      { line: "", cut: false },
      { line: "three", cut: false },
    ]);
  });

  test("a line of 2,000 characters is whole and one of 2,001 is cut", () => {
    expect(read(["a".repeat(2000), "\n"])).toEqual([{ line: "a".repeat(2000), cut: false }]);
    expect(read(["a".repeat(2000 + 1), "\nnext\n"])).toEqual([
      { line: "a".repeat(2000), cut: true },
      { line: "next", cut: false },
    ]);
  });

  test("a line that never ends is kept to 2,000 characters whatever arrives", () => {
    const lines: { line: string; cut: boolean }[] = [];
    const reader = new LineReader((line, cut) => lines.push({ line, cut }));
    const chunk = "z".repeat(1_000_000);
    for (let pushed = 0; pushed < 100; pushed++) reader.push(chunk);
    reader.push("\n");
    expect(lines).toEqual([{ line: "z".repeat(2000), cut: true }]);
  });

  test("end gives an unfinished line once and nothing when there is none", () => {
    expect(read(["abc"])).toEqual([{ line: "abc", cut: false }]);
    expect(read(["abc\n"])).toEqual([{ line: "abc", cut: false }]);
    expect(read([])).toEqual([]);
  });
});

describe("the line rate limiter", () => {
  function setup() {
    const clock = new TestClock();
    const lines: string[] = [];
    const counts: number[] = [];
    const limiter = new LineRateLimiter(
      clock,
      (line) => lines.push(line),
      (count) => counts.push(count),
    );
    return { clock, lines, counts, limiter };
  }

  test("it lets 20 lines through in a minute and counts the rest when the minute ends", () => {
    const { clock, lines, counts, limiter } = setup();
    for (let line = 1; line <= 25; line++) limiter.line(`line ${line}`);
    expect(lines).toHaveLength(20);
    expect(lines.at(-1)).toBe("line 20");
    expect(counts).toEqual([]);
    clock.advance(60_000 - 1);
    expect(counts).toEqual([]);
    clock.advance(1);
    expect(counts).toEqual([5]);
    expect(clock.pending).toBe(0);
  });

  test("a new minute lets 20 more lines through", () => {
    const { clock, lines, counts, limiter } = setup();
    for (let line = 1; line <= 21; line++) limiter.line(`a${line}`);
    clock.advance(60_000);
    for (let line = 1; line <= 22; line++) limiter.line(`b${line}`);
    expect(lines.filter((line) => line.startsWith("a"))).toHaveLength(20);
    expect(lines.filter((line) => line.startsWith("b"))).toHaveLength(20);
    expect(counts).toEqual([1]);
    limiter.end();
    expect(counts).toEqual([1, 2]);
  });

  test("a line after the minute, with no line left out, starts a new window with no count", () => {
    const { clock, lines, counts, limiter } = setup();
    for (let line = 1; line <= 20; line++) limiter.line(`a${line}`);
    clock.advance(60_000);
    for (let line = 1; line <= 20; line++) limiter.line(`b${line}`);
    expect(lines).toHaveLength(40);
    limiter.end();
    expect(counts).toEqual([]);
    expect(clock.pending).toBe(0);
  });

  test("end gives the count at once and stops the timer", () => {
    const { clock, counts, limiter } = setup();
    for (let line = 1; line <= 23; line++) limiter.line("x");
    expect(clock.pending).toBe(1);
    limiter.end();
    expect(counts).toEqual([3]);
    expect(clock.pending).toBe(0);
  });
});
