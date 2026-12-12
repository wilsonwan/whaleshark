import { randomBytes } from "node:crypto";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { expect, test } from "vite-plus/test";
import { PiOutput } from "./pi-output.ts";
import { secretMark } from "./given-secrets.ts";

const token = randomBytes(32).toString("base64url");

test("a partial tool update reaches the mapper but only its type reaches the raw log", () => {
  const output = new PiOutput(token, () => {});
  const update = { type: "tool_execution_update", partialResult: { text: "partial" } };
  const { line, record } = output.record(update);
  expect(record).toEqual(update);
  expect(line).toBe('{"type":"tool_execution_update"}');
});

test("the grant is forgotten on exit and retained across turns", () => {
  const output = new PiOutput(token, () => {});
  output.report({ type: "turn-ended", outcome: "done" });
  expect(output.scrub(token) === secretMark).toBe(true);
  output.report({ type: "exited", code: 0, signal: null });
  expect(output.scrub(token) === token).toBe(true);
});

test("stderr holds a prefix through line endings, preserves the next diagnostic and drains at exit", () => {
  const output = new PiOutput(token, () => {});
  for (let i = 1; i < token.length; i++) {
    const parts = [
      ...output.stderr("error: " + token.slice(0, i) + "\r"),
      ...output.stderr(""),
      ...output.stderr(token.slice(i) + "!"),
    ];
    expect(parts.join("") === "error: " + secretMark + "!").toBe(true);
  }
  const prefix = token.slice(0, 21);
  const next = "No session found matching 'test'";
  expect(output.stderr(prefix).join("") === "").toBe(true);
  expect(output.stderr(next).at(-1) === next).toBe(true);
  output.stderr(prefix);
  expect(output.endStderr() === prefix).toBe(true);
  expect(output.endStderr()).toBe("");
});

test("32 possible prefixes retain less than 8 MiB from 32 MiB of streamed text", () => {
  setFlagsFromString("--expose-gc");
  const gc = runInNewContext("gc") as () => void;
  let flushed = 0;
  const output = new PiOutput(token, (event) => {
    if (event.type === "text-appended" && event.text.length === 21) flushed++;
  });
  gc();
  const before = process.memoryUsage().heapUsed;
  for (let i = 0; i < 32; i++)
    output.report({
      type: "text-appended",
      key: String(i),
      text: "x".repeat(1024 * 1024) + "." + token.slice(0, 21),
    });
  gc();
  expect(process.memoryUsage().heapUsed - before).toBeLessThan(8 * 1024 * 1024);
  output.report({ type: "turn-ended", outcome: "done" });
  expect(flushed).toBe(32);
});

test("at most 2,000 keys hold a prefix, even for a single matching character", () => {
  const pieces: string[] = [];
  const output = new PiOutput(token, (event) => {
    if (event.type === "text-appended") pieces.push(event.text);
  });
  const append = (key: number, text: string) =>
    output.report({ type: "text-appended", key: String(key), text });
  for (let i = 0; i < 2000; i++) append(i, token[0]!);
  expect(pieces).toHaveLength(0);
  append(2000, "word." + token[0]);
  append(2001, token.slice(0, 21));
  expect(pieces.join("") === "word." + secretMark + secretMark).toBe(true);
  append(1999, "!");
  expect(pieces.at(-1) === token[0] + "!").toBe(true);
  append(2002, token.slice(0, 21));
  append(2002, token.slice(21));
  expect(pieces.at(-1)).toBe(secretMark);
  output.report({ type: "turn-ended", outcome: "done" });
  expect(pieces.length).toBe(2003);
});
