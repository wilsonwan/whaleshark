import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "vite-plus/test";
import { temporaryFolder } from "../apps/server/src/test-support.ts";
import type { TimelineItem } from "../packages/protocol/src/index.ts";
import {
  approvalResult,
  checkedLimits,
  usageMatches,
  capabilityReport,
  freshContext,
  modelMatches,
  trustFixture,
  configDigest,
  observations,
  passed,
  services,
} from "./opencode-check.ts";

test("a change in either global configuration changes the check, unrelated files do not", async () => {
  const root = await temporaryFolder();
  try {
    const dir = join(root.path, ".config", "opencode");
    await mkdir(dir, { recursive: true });
    const digest = () => configDigest(root.path);
    const initial = await digest();
    await writeFile(join(dir, "other"), "text");
    expect(await digest()).toBe(initial);
    await writeFile(join(dir, "opencode.json"), "{}");
    const first = await digest();
    expect(first).not.toBe(initial);
    await writeFile(join(dir, "opencode.jsonc"), "{}");
    expect(await digest()).not.toBe(first);
  } finally {
    await root.remove();
  }
});

test("finds service pids without counting private servers or inspecting their environment", async () => {
  const root = await temporaryFolder();
  try {
    for (const [id, name, args] of [
      ["1", "opencode", "serve\0--service"],
      ["2", "opencode", "serve"],
      ["3", "other", "serve\0--service"],
      ["4", "opencode", "--service"],
    ]) {
      await mkdir(join(root.path, id));
      await writeFile(join(root.path, id, "comm"), name);
      await writeFile(join(root.path, id, "cmdline"), name + "\0" + args + "\0");
    }
    expect(await services(root.path)).toEqual(["1"]);
  } finally {
    await root.remove();
  }
});

test("counts routes and dropped event types without reporting bodies, ids or peer text", () => {
  expect(
    observations(
      [
        "time id OpenCode POST /api/session/ses_a/prompt private",
        "time id OpenCode POST /api/session/ses_b/prompt private",
        "time id OpenCode GET /api/session/ses_c/message?cursor=private",
        "time id OpenCode dropped session.idle",
        "time id stderr: private",
      ].join("\n"),
    ),
  ).toEqual([
    "POST /api/session/{id}/prompt × 2",
    "GET /api/session/{id}/message × 1",
    "dropped session.idle × 1",
  ]);
});

test("checks each turn against its own result, including the file, diff and remembered word", () => {
  const envelope = { id: "a", seq: 1, rev: 1, time: 1 };
  const reply = {
    ...envelope,
    kind: "agent",
    author: "OpenCode",
    model: null,
    streaming: false,
    text: "ok",
  } as const;
  const tool = { ...envelope, kind: "tool", status: "done", duration: null } as const;
  const command = {
    ...tool,
    tool: {
      kind: "command",
      command: "cat notes.txt",
      output: "one",
      outputTruncated: false,
      exitCode: 0,
    },
  } satisfies TimelineItem;
  const edit: TimelineItem = {
    ...tool,
    tool: {
      kind: "edit",
      changesOmitted: 0,
      changes: [
        {
          path: "notes.txt",
          change: "modified",
          binary: false,
          linesOmitted: 0,
          hunks: [{ oldStart: 2, newStart: 2, lines: [{ text: "kumquat", kind: "added" }] }],
        },
      ],
    },
  };
  const file = "one\nkumquat\nthree\n";
  expect(passed(0, [reply], file)).toBe(true);
  expect(passed(1, [command], file)).toBe(true);
  expect(passed(1, [{ ...command, tool: { ...command.tool, exitCode: 3 } }], file)).toBe(false);
  expect(passed(2, [reply, { ...envelope, kind: "turn-end", outcome: "stopped" }], file)).toBe(
    true,
  );
  expect(passed(3, [edit], file)).toBe(true);
  expect(passed(3, [edit], "")).toBe(false);
  expect(passed(4, [{ ...reply, text: "kumquat" }], file)).toBe(true);
  for (let index = 0; index < 5; index++) expect(passed(index, [], file)).toBe(false);
});

test("the approval check requires the requested decision, edit, question and trust evidence", async () => {
  const root = await temporaryFolder();
  try {
    const project = join(root.path, "project");
    const marker = join(root.path, "marker");
    await trustFixture(project, marker);
    const envelope = { id: "a", seq: 1, rev: 1, time: 1 };
    const reply = {
      ...envelope,
      kind: "agent",
      author: "OpenCode",
      model: null,
      streaming: false,
      text: "kelpberry",
    } as const;
    const request = {
      ...envelope,
      kind: "request",
      request: "a",
      outcome: "answered",
      details: {
        kind: "approval",
        title: "shell",
        reason: null,
        subject: { kind: "command", command: "pwd" },
        choices: [],
      },
      choice: { label: "Allow once", allows: true },
    } satisfies TimelineItem;
    const tool = {
      ...envelope,
      kind: "tool",
      duration: null,
      status: "done",
      tool: {
        kind: "command",
        command: "cat notes.txt",
        output: null,
        exitCode: 0,
        outputTruncated: false,
      },
    } satisfies TimelineItem;
    expect(approvalResult(0, [request, tool], "", false)).toBe(true);
    expect(approvalResult(1, [request, tool], "", false)).toBe(false);
    expect(
      approvalResult(
        1,
        [
          { ...request, choice: { label: "Deny", allows: false } },
          { ...tool, status: "declined" },
        ],
        "",
        false,
      ),
    ).toBe(true);
    expect(approvalResult(2, [request], "ok", false)).toBe(false);
    expect(approvalResult(2, [], "ok", false)).toBe(true);
    expect(approvalResult(3, [], "", false)).toBeUndefined();
    expect(
      approvalResult(3, [{ ...request, details: { kind: "question", questions: [] } }], "", false),
    ).toBe(true);
    expect(approvalResult(4, [tool], "", false)).toBe(true);
    expect(
      approvalResult(
        3,
        [{ ...request, outcome: "dismissed", details: { kind: "question", questions: [] } }],
        "",
        false,
      ),
    ).toBe(false);
    expect(approvalResult(5, [], "", false)).toBe(false);
    expect(approvalResult(5, [reply], "", false)).toBe(false);
    expect(
      approvalResult(
        5,
        [{ ...envelope, kind: "turn-end", outcome: "failed", error: "not trusted" }],
        "",
        false,
      ),
    ).toBe(true);
    expect(approvalResult(6, [reply], "", true)).toBe(true);
    expect(approvalResult(6, [reply], "", false)).toBe(false);
  } finally {
    await root.remove();
  }
});

test("the conversation check names every omission", () => {
  expect(capabilityReport({ images: true, files: false, steer: false })).toContain(
    "Omissions files, steer",
  );
  expect(capabilityReport({ images: true })).toContain("Omissions none");
});

test("the conversation check compares the assistant model, selected variant and latest context snapshot", () => {
  const model = { providerID: "p", id: "m", variant: "high" };
  const items = [{ kind: "agent", model: "m" }] as TimelineItem[];
  expect(modelMatches(items, model, "p/m")).toBe(true);
  expect(modelMatches(items, model, "p/other")).toBe(false);
  expect(modelMatches(items, model, "p/m", "high")).toBe(true);
  expect(modelMatches(items, model, "p/m", "low")).toBe(false);
  expect(modelMatches([], model, "p/m", "high")).toBe(false);
  const window = { measured: 2, limit: 10 };
  const context = { used: 2, limit: 10 };
  expect(freshContext(1, 2, window, context)).toBe(true);
  expect(freshContext(2, 2, window, context)).toBe(false);
  expect(freshContext(1, 2, window, { ...context, used: 1 })).toBe(false);
  expect(freshContext(1, 2, window, { ...context, limit: 12 })).toBe(false);
});

test("the usage check compares the single reported row to the assistant's own figures", () => {
  const row = {
    model: "test/model",
    agent: "opencode",
    input: 10,
    output: 6,
    turns: 1,
    cacheRead: 1,
    cacheWrite: 2,
    cacheHitRate: 1 / 11,
    reportedCostMicros: 3,
    estimatedCostMicros: 0,
    unpricedTokens: 0,
    priced: "reported" as const,
  };
  const report = { totals: row, rows: [row], next: null, pricesAsOf: null, overridden: 0 };
  const assistant = {
    model: { providerID: "test", id: "model" },
    cost: 0.0000025,
    tokens: { input: 10, output: 4, reasoning: 2, cache: { read: 1, write: 2 } },
  };
  expect(usageMatches(report, assistant)).toBe(true);
  for (const changed of [
    { turns: 2 },
    { model: null },
    { input: 11 },
    { output: 4 },
    { cacheRead: 0 },
    { cacheWrite: 0 },
    { priced: "estimated" as const },
    { reportedCostMicros: 2 },
  ])
    expect(usageMatches({ ...report, rows: [{ ...row, ...changed }] }, assistant)).toBe(false);
  expect(usageMatches({ ...report, rows: [row, row] }, assistant)).toBe(false);
  expect(usageMatches(report, { ...assistant, cost: undefined })).toBe(false);
  expect(usageMatches(report, null)).toBe(false);
  expect(
    usageMatches(
      { ...report, rows: [{ ...row, reportedCostMicros: 0 }] },
      { ...assistant, cost: 0 },
    ),
  ).toBe(true);
});

test("the limits check needs fresh windows and unchanged OpenCode history", () => {
  const windows = [
    {
      id: "go-weekly",
      label: "Weekly",
      percentUsed: 10,
      resetsAt: null,
      lengthMs: null,
      scope: null,
    },
  ];
  const limits = { plan: "OpenCode Go", windows, banked: null };
  const reading = {
    agent: "opencode",
    state: "ok" as const,
    readAt: 1000,
    limits,
    spendReset: false,
    message: null,
  };
  expect(checkedLimits(reading, "a", "a")).toBe(true);
  expect(checkedLimits(reading, undefined, "a")).toBe(false);
  expect(checkedLimits({ ...reading, state: "failed" })).toBe(false);
  expect(checkedLimits({ ...reading, limits: { ...limits, windows: [] } })).toBe(false);
  expect(checkedLimits({ ...reading, spendReset: true })).toBe(false);
});
