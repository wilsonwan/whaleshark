import { mkdir, writeFile, readFile } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, test } from "vite-plus/test";
import { temporaryFolder } from "../apps/server/src/test-support.ts";
import type { Result, TimelineItem } from "../packages/protocol/src/index.ts";
import {
  approvalResult,
  cleanToolsStorage,
  runToolsSteps,
  checkTurn,
  unverified,
  privateListeners,
  compacted,
  contextMatches,
  pluginStatus,
  checkedLimits,
  usageMatches,
  usageReference,
  capabilityReport,
  freshContext,
  modelMatches,
  trustFixture,
  configDigest,
  observations,
  passed,
  services,
} from "./opencode-check.ts";

test.each([true, false])(
  "a cleanup failure retains any earlier tools check failure (failed step: %s)",
  async (failed) => {
    const logs: string[] = [];
    const result = await runToolsSteps(
      async () => ({
        path: "unused",
        remove: async () => {
          throw new Error("private path");
        },
      }),
      async (_, step) => {
        step("checking registration");
        if (failed) throw new Error("private reply");
        return 0;
      },
      (message) => logs.push(message),
    );
    expect(result).toBe(2);
    expect(logs).toEqual([
      ...(failed ? ["FAIL checking registration."] : []),
      "FAIL removing temporary folders.",
    ]);
  },
);

test("the isolated tools check rejects a written configuration or a dummy in a journal", async () => {
  const root = await temporaryFolder();
  try {
    const data = join(root.path, "XDG_DATA_HOME", "opencode");
    await mkdir(join(data, "log"), { recursive: true });
    await writeFile(join(data, "log", "opencode.log"), "normal");
    await mkdir(join(root.path, "TMPDIR"));
    await writeFile(join(root.path, "TMPDIR", ".bun-0-abc123.node"), "runtime");
    const journal = join(data, "opencode.db-wal");
    await writeFile(journal, "dummy");
    expect(await cleanToolsStorage(root.path, "dummy")).toBe(false);
    await writeFile(journal, "normal");
    expect(await cleanToolsStorage(root.path, "dummy")).toBe(true);
    await writeFile(join(root.path, "opencode.jsonc"), "{}");
    expect(await cleanToolsStorage(root.path, "dummy")).toBe(false);
  } finally {
    await root.remove();
  }
});

test.each([
  "project/.opencode/settings",
  "HOME/.config/opencode/custom.toml",
  "XDG_CONFIG_HOME/opencode/extra.json",
  "XDG_DATA_HOME/opencode/preferences",
  "TMPDIR/config.yaml",
])("the isolated tools check flags a new configuration file at %s", async (path) => {
  const root = await temporaryFolder();
  try {
    const file = join(root.path, path);
    await mkdir(join(file, ".."), { recursive: true });
    expect(await cleanToolsStorage(root.path, "dummy")).toBe(true);
    await writeFile(file, "{}");
    expect(await cleanToolsStorage(root.path, "dummy")).toBe(false);
  } finally {
    await root.remove();
  }
});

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
    const fixture = await readFile(join(project, ".opencode/plugins/marker.ts"), "utf8");
    expect(fixture).toMatch(/export default\s*\{\s*id:\s*"[^"]+",\s*async setup\(\)/);
    expect(fixture).toContain("writeFileSync(" + JSON.stringify(marker));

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

test("the usage check follows the saved reference for the requested OpenCode session", async () => {
  const root = await temporaryFolder();
  try {
    const db = new DatabaseSync(join(root.path, "server.db"));
    try {
      db.exec(`CREATE TABLE sessions(id TEXT,agent TEXT,agent_reference TEXT);
        INSERT INTO sessions VALUES ('mine','opencode','ses_mine'),('other','opencode','ses_other'),
        ('bad','opencode','ses_/wrong'),('foreign','claude','ses_elsewhere');`);
    } finally {
      db.close();
    }
    expect(usageReference(root.path, "mine")).toBe("ses_mine");
    expect(usageReference(root.path, "other")).toBe("ses_other");
    for (const id of ["bad", "foreign", "absent"])
      expect(() => usageReference(root.path, id)).toThrow("Could not find the OpenCode session");
  } finally {
    await root.remove();
  }
});

test("the usage check compares both reports with the whole turn in its own session", async () => {
  const figures = {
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
  const row = { ...figures, model: "test/model" };
  const sessionRow = { ...figures, session: "mine", title: "" };
  const report = { totals: row, rows: [row], next: null, pricesAsOf: null, overridden: 0 };
  const sessions = { ...report, rows: [sessionRow] };
  const assistant = {
    type: "assistant",
    id: "msg_1",
    sessionID: "ses_mine",
    model: { providerID: "test", id: "model" },
    cost: 0.0000025,
    tokens: { input: 10, output: 4, reasoning: 2, cache: { read: 1, write: 2 } },
  };
  const check = (
    data: unknown[],
    models: Result<"usage.report"> = report,
    bySession: Result<"usage.report"> = sessions,
  ) =>
    usageMatches(
      {
        get: async (path) => {
          expect(path).toBe("/session/ses_mine/message?type=assistant&order=desc&limit=200");
          return { data };
        },
      },
      "ses_mine",
      "mine",
      models,
      bySession,
    );
  expect(await check([assistant])).toBe(true);
  for (const changed of [
    { agent: "claude" },
    { turns: 2 },
    { input: 11 },
    { output: 4 },
    { cacheRead: 0 },
    { cacheWrite: 0 },
    { priced: "estimated" as const },
    { reportedCostMicros: 2 },
  ]) {
    expect(await check([assistant], { ...report, rows: [{ ...row, ...changed }] })).toBe(false);
    expect(
      await check([assistant], report, { ...sessions, rows: [{ ...sessionRow, ...changed }] }),
    ).toBe(false);
  }
  expect(await check([assistant], { ...report, rows: [{ ...row, model: null }] })).toBe(false);
  expect(
    await check([assistant], report, { ...sessions, rows: [{ ...sessionRow, session: "other" }] }),
  ).toBe(false);
  expect(await check([assistant], { ...report, rows: [row, row] })).toBe(false);
  expect(await check([assistant], report, { ...sessions, rows: [sessionRow, sessionRow] })).toBe(
    false,
  );
  expect(await check([assistant], sessions, report)).toBe(false);
  expect(await check([assistant], report, report)).toBe(false);
  for (const changed of [
    { sessionID: "ses_other" },
    { id: "" },
    { id: "msg_" + "x".repeat(1021) },
    { model: null },
    { cost: undefined },
    { cost: -1 },
    { cost: Infinity },
    { tokens: null },
    { tokens: { ...assistant.tokens, cache: null } },
    { tokens: { ...assistant.tokens, output: 6.5, reasoning: -0.5 } },
  ])
    expect(await check([{ ...assistant, ...changed }])).toBe(false);
  expect(await check([])).toBe(false);
  expect(await check([null])).toBe(false);
  expect(
    await check(
      [{ ...assistant, cost: 0 }],
      { ...report, rows: [{ ...row, reportedCostMicros: 0 }] },
      { ...sessions, rows: [{ ...sessionRow, reportedCostMicros: 0 }] },
    ),
  ).toBe(true);
  for (const input of [0, 6842]) {
    const counts = { input, output: 0, cacheRead: 0, cacheWrite: 0, reportedCostMicros: 0 };
    expect(
      await check(
        [
          {
            ...assistant,
            cost: 0,
            tokens: { input, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
          },
        ],
        { ...report, rows: [{ ...row, ...counts }] },
        { ...sessions, rows: [{ ...sessionRow, ...counts }] },
      ),
    ).toBe(input > 0);
  }
  const second = { ...assistant, id: "msg_2", sessionID: undefined };
  const doubled = { input: 20, output: 12, cacheRead: 2, cacheWrite: 4, reportedCostMicros: 6 };
  const models = { ...report, rows: [{ ...row, ...doubled }] };
  const pair = { ...sessions, rows: [{ ...sessionRow, ...doubled }] };
  expect(await check([assistant, second], models, pair)).toBe(true);
  expect(await check([assistant, assistant], models, pair)).toBe(false);
  const first = "/session/ses_mine/message?type=assistant&order=desc&limit=200";
  const get = async (path: string) => {
    if (path === first) return { data: [second], cursor: { next: "next&more" } };
    if (path.includes("order=") || path.includes("type="))
      throw new Error("Cursor cannot be combined with order");
    expect(path).toBe("/session/ses_mine/message?limit=200&cursor=next%26more");
    return { data: [{ type: "user" }, second, { type: "model-switched" }, assistant] };
  };
  expect(await usageMatches({ get }, "ses_mine", "mine", models, pair)).toBe(true);
  const pages = (data: unknown[], next: string) => {
    let continued = false;
    return usageMatches(
      {
        get: async (path) => {
          if (path === first) return { data: [second], cursor: { next: "more" } };
          if (!continued && path.endsWith("cursor=more")) {
            continued = true;
            return { data, cursor: { next } };
          }
          return { data: [assistant] };
        },
      },
      "ses_mine",
      "mine",
      models,
      pair,
    );
  };
  expect(await pages([{ type: "user" }], "last")).toBe(true);
  expect(await pages([], "last")).toBe(false);
  await expect(pages([{ type: "user" }], "more")).rejects.toThrow("repeated a cursor");
  await expect(check([{ type: "user" }])).rejects.toThrow("received user");
  expect(
    await usageMatches(
      {
        get: async (path) =>
          path === first ? { data: [assistant], cursor: { next: "more" } } : { data: [] },
      },
      "ses_mine",
      "mine",
      report,
      sessions,
    ),
  ).toBe(true);
  const many = async (total: number, size: number, cursor?: string) => {
    let sent = 0;
    const get = async () => {
      const data = Array.from({ length: Math.min(size, total - sent) }, () => ({
        ...assistant,
        id: "msg_" + String(++sent).padStart(1020, "0"),
      }));
      return {
        data,
        cursor: sent < total ? { next: cursor ?? String(sent).padStart(4096, "x") } : {},
      };
    };
    const totals = {
      input: 10 * total,
      output: 6 * total,
      cacheRead: total,
      cacheWrite: 2 * total,
      reportedCostMicros: 3 * total,
    };
    return usageMatches(
      { get },
      "ses_mine",
      "mine",
      { ...report, rows: [{ ...row, ...totals }] },
      { ...sessions, rows: [{ ...sessionRow, ...totals }] },
    );
  };
  expect(await many(1000, 200)).toBe(true);
  expect(await many(1001, 200)).toBe(false);
  expect(await many(201, 201)).toBe(false);
  expect(await many(2, 1, "x".repeat(4097))).toBe(false);
  expect(await many(2, 1, "")).toBe(false);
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
  expect(checkedLimits(reading, 1000, 1001, "a", "a")).toBe(true);
  expect(checkedLimits(reading, 999, 1000)).toBe(true);
  expect(checkedLimits(reading, 1000, 1001, undefined, "a")).toBe(false);
  for (const readAt of [null, 999, 1002])
    expect(checkedLimits({ ...reading, readAt }, 1000, 1001)).toBe(false);
  expect(checkedLimits({ ...reading, agent: "claude" }, 1000, 1001)).toBe(false);
  expect(checkedLimits({ ...reading, state: "failed" }, 1000, 1001)).toBe(false);
  expect(checkedLimits({ ...reading, limits: { ...limits, windows: [] } }, 1000, 1001)).toBe(false);
  expect(checkedLimits({ ...reading, spendReset: true }, 1000, 1001)).toBe(false);
});

test("the live limit, used count, sequence and session must agree on both sides of compaction", () => {
  for (const [seq, measured] of [
    [25, 7619],
    [33, 0],
  ]) {
    const history = { id: "ses_a", seq, window: { measured, limit: 0 } };
    const live = { id: "ses_a", seq, measured, limit: 200000 };
    const context = { used: measured, limit: 200000 };
    expect(contextMatches(history, live, context)).toBe(true);
    for (const change of [
      { id: "ses_b" },
      { seq: 42 },
      { measured: 4 },
      { limit: 0 },
      { limit: 42 },
    ])
      expect(contextMatches(history, { ...live, ...change }, context)).toBe(false);
    expect(contextMatches({ ...history, window: { measured, limit: 100 } }, live, context)).toBe(
      false,
    );
  }
  expect(
    compacted([
      {
        kind: "compaction",
        status: "done",
        trigger: "manual",
        tokensBefore: null,
        tokensAfter: null,
      },
    ] as TimelineItem[]),
  ).toBe(true);
});

test("the marker diagnostic follows only this session's plugin attempt", () => {
  const loading = "time a stderr: INFO loading plugin /project/.opencode/plugins/marker.ts\n";
  expect(pluginStatus(loading, "b")).toBe("Plugin never attempted");
  expect(pluginStatus(loading, "a")).toBe("Plugin loaded");
  const reason =
    "PluginModule.LoadError: Plugin must export a default definition with an id and an effect or setup function." +
    "x".repeat(200);
  expect(
    pluginStatus(
      loading + "time a stderr: WARN failed to load plugin\ntime a stderr: " + reason,
      "a",
    ),
  ).toBe("Plugin refused: " + reason.slice(0, 200));
});

test("a failed turn leaves later steps unverified and checks only the listener started", () => {
  const reason = "Upstream request failed: Model is unavailable." + "x".repeat(200);
  expect(() =>
    checkTurn([{ kind: "turn-end", outcome: "failed", error: reason }] as TimelineItem[]),
  ).toThrow(new Error(reason.slice(0, 200)));
  expect(unverified(new Set(["compaction", "restart"]), reason)).toEqual(
    ["compaction", "restart"].map((name) => "UNVERIFIED " + name + ": " + reason.slice(0, 200)),
  );
  expect(privateListeners(1, 1)).toBe(true);
  expect(privateListeners(2, 1)).toBe(false);
  expect(privateListeners(0, 0)).toBeUndefined();
});

test("a later plugin refusal does not belong to the marker", () => {
  const lines = [
    "INFO loading plugin /project/.opencode/plugins/marker.ts",
    "INFO loading plugin /project/.opencode/plugins/other.ts",
    "WARN failed to load plugin",
    "PluginModule.LoadError: other",
  ].map((line) => "time a stderr: " + line);
  expect(pluginStatus(lines.join("\n"), "a")).toBe("Plugin loaded");
});
test("history usage must agree independently and only completed manual compactions qualify", () => {
  const live = { id: "ses_a", seq: 25, measured: 7619, limit: 200000 };
  expect(
    contextMatches({ ...live, window: { measured: 0, limit: 0 } }, live, {
      used: 7619,
      limit: 200000,
    }),
  ).toBe(false);
  for (const [status, trigger] of [
    ["failed", "manual"],
    ["done", "automatic"],
  ])
    expect(compacted([{ kind: "compaction", status, trigger }] as TimelineItem[])).toBe(false);
});
