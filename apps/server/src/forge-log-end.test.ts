import { expect, test } from "vite-plus/test";
import { maxForgeLogEndBytes, maxForgeLogEndLines } from "@whaleshark/protocol";
import { LogTail, keptTailBytes, linesThatMatter } from "./forge-log-end.ts";

function tailOf(...chunks: string[]) {
  const tail = new LogTail();
  for (const chunk of chunks) tail.push(Buffer.from(chunk));
  return tail.lines();
}

test("the tail numbers lines across chunks, drops colour codes and carriage returns and keeps an unfinished last line", () => {
  expect(tailOf("one\ntw", "o\r\n\x1b[31mred\x1b[0m\nlast")).toEqual({
    lines: [
      { line: 1, time: null, text: "one", cut: false },
      { line: 2, time: null, text: "two", cut: false },
      { line: 3, time: null, text: "red", cut: false },
      { line: 4, time: null, text: "last", cut: false },
    ],
    total: 4,
  });
  expect(tailOf()).toEqual({ lines: [], total: 0 });
});

test("a long log keeps only whole lines from its last part, with their real numbers", () => {
  const line = "x".repeat(99) + "\n";
  const count = Math.ceil((keptTailBytes * 3) / line.length);
  const tail = new LogTail();
  for (let i = 0; i < count; i++) tail.push(Buffer.from(line));
  const { lines, total } = tail.lines();
  expect(total).toBe(count);
  expect(lines.at(-1)?.line).toBe(count);
  expect(lines.length).toBeLessThanOrEqual(keptTailBytes / line.length);
  expect(lines.every((item) => item.text === "x".repeat(99))).toBe(true);
  expect(lines[0]!.line).toBe(count - lines.length + 1);
});

test("the lines that matter end at the last error, without blank lines or group markers", () => {
  const { lines, total } = tailOf(
    [
      "2026-03-01T10:00:00.0000000Z ##[group]Run tests",
      "FAIL src/upload/queue.test.ts",
      "",
      "expected 3 requests, got 4",
      "##[endgroup]",
      "##[error]Process completed with exit code 1.",
      "Post job cleanup.",
      "Cleaning up orphan processes",
    ].join("\n"),
  );
  expect(linesThatMatter(lines, total)).toEqual({
    lines: [
      { line: 2, time: null, text: "FAIL src/upload/queue.test.ts", cut: false },
      { line: 4, time: null, text: "expected 3 requests, got 4", cut: false },
      { line: 6, time: null, text: "##[error]Process completed with exit code 1.", cut: false },
    ],
    total: 8,
  });
});

test("without an error the last lines are taken, within the line and size limits", () => {
  const many = Array.from({ length: 100 }, (_, i) => "line " + (i + 1)).join("\n");
  const { lines, total } = tailOf(many);
  const end = linesThatMatter(lines, total);
  expect(end.lines).toHaveLength(maxForgeLogEndLines);
  expect(end.lines[0]?.text).toBe("line 61");
  expect(end.lines.at(-1)?.text).toBe("line 100");
  const wide = tailOf(Array.from({ length: 40 }, () => "🌊".repeat(2000)).join("\n"));
  const bounded = linesThatMatter(wide.lines, wide.total);
  expect(bounded.lines.length).toBeGreaterThan(0);
  expect(bounded.lines.at(-1)?.line).toBe(40);
  expect(Buffer.byteLength(JSON.stringify(bounded))).toBeLessThanOrEqual(maxForgeLogEndBytes);
});
