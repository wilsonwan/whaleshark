import { expect, test } from "vite-plus/test";
import { toolItem, userItem } from "../test/timeline";
import { latestPlan } from "./plan";

const todo = (seq: number, todos: unknown, status: Parameters<typeof toolItem>[2] = "done") =>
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
      { text: "Read the code", state: "done" },
      { text: "Fix the bug", state: "doing" },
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

test("a switch clears the list until the next successful write", () => {
  const items = [
    todo(1, [{ content: "Old", status: "pending" }]),
    {
      ...userItem(2),
      kind: "agent-switch" as const,
      from: { id: "first", name: "First" },
      to: { id: "second", name: "Second" },
      handover: "",
      leftOut: 0,
    },
  ];
  expect(latestPlan(items)).toBeNull();
  expect(latestPlan([...items, todo(3, [{ content: "New", status: "pending" }])])).toEqual({
    kind: "steps",
    steps: [{ text: "New", state: "todo" }],
  });
});

test.each(["running", "cancelled"] as const)("a %s write keeps the previous list", (status) => {
  const first = todo(1, [{ content: "Keep", status: "pending" }]);
  expect(latestPlan([first, todo(2, [], status)])).toEqual(latestPlan([first]));
});
