import { expect, test } from "vite-plus/test";
import { toolItem, userItem } from "../test/timeline";
import { latestPlan } from "./plan";

const todo = (seq: number, todos: unknown, status: "done" | "failed" | "running" = "done") =>
  toolItem(
    seq,
    {
      kind: "other",
      name: "TodoWrite",
      summary: null,
      input: typeof todos === "string" ? todos : JSON.stringify({ todos }),
      output: null,
    },
    status,
  );

test("the plan is the last to-do list the agent wrote, with each step's state", () => {
  const plan = latestPlan([
    userItem(1),
    todo(2, [{ content: "Read the code", status: "in_progress", activeForm: "Reading" }]),
    todo(3, [
      { content: "Read the code", status: "completed", activeForm: "Reading" },
      { content: "Fix the bug", status: "in_progress", activeForm: "Fixing" },
    ]),
    todo(4, [{ content: "Ignored", status: "pending" }], "failed"),
  ]);
  expect(plan).toEqual({
    kind: "steps",
    steps: [
      { text: "Read the code", status: "completed" },
      { text: "Fix the bug", status: "in_progress" },
    ],
  });
});

test("no to-do list means no plan, and one that cannot be read says so", () => {
  expect(latestPlan([userItem(1)])).toBeNull();
  expect(latestPlan([todo(1, '{"todos":[{"content":"cut')])).toEqual({ kind: "unreadable" });
  expect(latestPlan([todo(1, [{ content: "x", status: "later" }])])).toEqual({
    kind: "unreadable",
  });
});
