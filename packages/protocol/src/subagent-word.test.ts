import { expect, test } from "vite-plus/test";
import { subagentWord } from "./index.ts";

const from = { session: "child" };

test("tells the report and the question of a subagent by their first line", () => {
  const report = 'Subagent "Say "hi" (soon)" (child) ended its turn: done. The following';
  expect(subagentWord({ from, text: report })).toEqual({
    kind: "report",
    title: 'Say "hi" (soon)',
  });
  const question = 'Subagent "Hours" (child) is waiting for an answer to question q1. Use';
  expect(subagentWord({ from, text: question })).toEqual({ kind: "question", title: "Hours" });
  const session = 'Session "Hours" (child) ended its turn: failed: no. The following';
  expect(subagentWord({ from, text: session })).toEqual({ kind: "report", title: "Hours" });
});

test("leaves every other message as it is", () => {
  const text = 'Subagent "Hours" (child) ended its turn: done.';
  expect(subagentWord({ text })).toBeNull();
  expect(subagentWord({ from: { session: "other" }, text })).toBeNull();
  expect(subagentWord({ from, text: `See: ${text}` })).toBeNull();
  expect(subagentWord({ from, text: 'Subagent "Hours" (child) says hello' })).toBeNull();
});
