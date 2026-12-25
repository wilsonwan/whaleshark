import { acpStandInPath, acpStandInVersion } from "../apps/server/src/test-setups.ts";
import { existsSync, readFileSync, writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { messageEvidence, secretResult, checkTools } from "./acp-tools-check.ts";
import { askPerson, answerUntil } from "./acp-approvals-check.ts";
import { checkEdit, CheckView } from "./claude-code-check.ts";
import { acpTest, conversationHooks } from "../apps/server/src/test-acp-hooks.ts";
import { describe, expect, test } from "vite-plus/test";
import {
  conversationEvidence,
  conversationChecks,
  conversationReport,
  judgement,
} from "./acp-conversation-check.ts";
import { antigravity } from "../apps/server/src/antigravity.ts";
import type { Agent, ItemContent, TimelineItem } from "../packages/protocol/src/index.ts";
import {
  runAcpCheck,
  checkExit,
  baseEdit,
  AcpCheckView,
  modelListFailure,
  changedWord,
  checkAgentsList,
  checkResumeWord,
  formatReport,
  hashChanges,
  hashFiles,
  permissionNotes,
  permissionObservations,
  readAcpRawLog,
  readHandshake,
  tallyAcp,
  toolCallShapes,
  type AcpLogged,
} from "./acp-check.ts";

test("model list errors use a bounded public reason", () => {
  const privateText = "token=" + "x".repeat(201);
  expect(modelListFailure(new Error(privateText))).toBe("model list: the agent is unavailable");
  expect(
    modelListFailure(
      new Error("The agent did not list its models within 30 seconds" + privateText),
    ),
  ).toBe("model list: the listing timed out");
});

const time = "2026-01-01T00:00:00.000Z";
const json = (value: unknown) => JSON.stringify(value);
const file = (...lines: string[]) => `${lines.join("\n")}\n`;
const fromAgent = (session: string, value: unknown) => `${time} ${session} ${json(value)}`;
const toAgent = (session: string, value: unknown) =>
  `${time} ${session} to the agent: ${json(value)}`;
const logged = (direction: "from" | "to", message: Record<string, unknown>): AcpLogged => ({
  session: "s1",
  direction,
  message,
});
const update = (value: Record<string, unknown>) =>
  logged("from", {
    jsonrpc: "2.0",
    method: "session/update",
    params: { sessionId: "a1", update: value },
  });

test("the report reads the raw log and prints what the adapter dropped, without the agent's text", () => {
  const request = (id: number) => ({
    jsonrpc: "2.0",
    id,
    method: "session/request_permission",
    params: {
      sessionId: "a1",
      toolCall: { toolCallId: "t1", rawInput: { Path: "private" } },
      options: [
        { optionId: "yes", kind: "allow_once" },
        { optionId: "no", kind: "reject_once" },
      ],
    },
  });
  const sessionUpdate = (value: Record<string, unknown>) => ({
    jsonrpc: "2.0",
    method: "session/update",
    params: { sessionId: "a1", update: value },
  });
  const reading = readAcpRawLog([
    file(
      toAgent("s1", { jsonrpc: "2.0", id: 0, method: "initialize" }),
      fromAgent("s1", { jsonrpc: "2.0", id: 1, result: { protocolVersion: 2 } }),
      fromAgent("s1", {
        jsonrpc: "2.0",
        id: 0,
        result: { protocolVersion: 1, agentCapabilities: { loadSession: true }, authMethods: [] },
      }),
      toAgent("s1", { jsonrpc: "2.0", id: 1, method: "session/new" }),
      fromAgent("s1", {
        jsonrpc: "2.0",
        id: 1,
        result: {
          sessionId: "agent-1",
          modes: { currentModeId: "plan", availableModes: [{ id: "plan" }, { id: "code" }] },
          configOptions: [{ id: "model", type: "select", category: "model" }],
        },
      }),
      fromAgent("s1", sessionUpdate({ sessionUpdate: "agent_message_chunk", content: "private" })),
      fromAgent(
        "s1",
        sessionUpdate({
          sessionUpdate: "tool_call",
          toolCallId: "t1",
          kind: "think",
          title: "private",
        }),
      ),
      fromAgent("s1", sessionUpdate({ sessionUpdate: "tool_call_update", toolCallId: "t1" })),
      fromAgent("s1", sessionUpdate({ sessionUpdate: "plan" })),
      fromAgent("s1", request(9)),
      toAgent("s1", {
        jsonrpc: "2.0",
        id: 9,
        result: { outcome: { outcome: "selected", optionId: "yes" } },
      }),
      fromAgent("s1", request(10)),
      toAgent("s1", { jsonrpc: "2.0", id: "10", result: { outcome: { outcome: "cancelled" } } }),
      fromAgent("s1", request(12)),
      toAgent("s1", { jsonrpc: "2.0", id: 12, result: { outcome: { outcome: "cancelled" } } }),
      fromAgent("s1", { jsonrpc: "2.0", id: 11, method: "fs/read_text_file" }),
      fromAgent("s1", { jsonrpc: "2.0", method: "$/log" }),
      toAgent("s1", {
        jsonrpc: "2.0",
        id: 2,
        method: "session/load",
        params: { sessionId: "agent-2" },
      }),
    ),
    file(`${time} s1 stderr: noise`, `${time} s1 {"cut…`, "garbage"),
  ]);
  const { entries } = reading;
  const text = formatReport({
    agent: "Antigravity",
    version: "1.5.29",
    results: [{ name: "turn 1: a reply", passed: false, reason: "no agent item" }],
    handshake: readHandshake(entries),
    notes: permissionNotes(permissionObservations(entries)),
    tally: tallyAcp(entries),
    toolShapes: toolCallShapes(entries),
    configChanges: [],
    configFiles: ["/h/a.json"],
    reading,
  }).join("\n");
  for (const line of [
    "Antigravity version: 1.5.29",
    "Protocol version initialize returned: 1",
    'Capabilities initialize returned: {"loadSession":true}',
    "Modes session/new returned: plan, code",
    "Mode session/new started in: plan",
    "Config options session/new returned: model (select, model)",
    "FAIL  turn 1: a reply: no agent item",
    "permission request 1 offered allow_once, reject_once; the adapter chose allow_once",
    "permission request 2 offered allow_once, reject_once; the adapter chose nothing that was logged",
    "permission request 3 offered allow_once, reject_once; the adapter chose cancelled",
    "call 1: {sessionUpdate: tool_call, toolCallId: string, kind: think, title: string}",
    "Update types the adapter dropped:\n  plan: 1\n",
    "Tool kinds the adapter mapped to other:\n  think: 1\n",
    "Request methods the adapter declined:\n  fs/read_text_file: 1\n",
    "Notification methods the adapter dropped:\n  $/log: 1\n",
    "Configuration files unchanged: /h/a.json",
    "Sessions left in the agent's own history: agent-1, agent-2",
    "Raw log: 18 messages, 1 stderr lines, 1 cut entries, 1 other entries",
  ])
    expect(text).toContain(line);
  expect(text).not.toContain("private");
  expect(permissionNotes(permissionObservations([]))).toEqual(["no permission request came"]);
});

describe("the configuration file hashes", () => {
  const read = (files: Record<string, string>) => async (path: string) =>
    path in files ? new TextEncoder().encode(files[path]) : undefined;

  test("reports a file that changed, was added or was removed, and nothing else", async () => {
    const before = await hashFiles(
      ["/a", "/b", "/c", "/d"],
      read({ "/a": "1", "/b": "1", "/d": "1" }),
    );
    const after = await hashFiles(
      ["/a", "/b", "/c", "/d"],
      read({ "/a": "2", "/b": "1", "/c": "1" }),
    );
    expect(hashChanges(before, after)).toEqual(["/a changed", "/c was added", "/d was removed"]);
    expect(hashChanges(before, before)).toEqual([]);
  });
});

let counter = 0;
const item = (content: ItemContent): TimelineItem => ({
  id: `i${++counter}`,
  seq: ++counter,
  rev: ++counter,
  time: 0,
  ...content,
});
const agentItem = (text: string) =>
  item({ kind: "agent", author: "A", model: null, text, streaming: false });
const userItem = (text: string) =>
  item({ kind: "user", text, attachments: [], steer: false } as unknown as ItemContent);
const command = (status: "done" | "declined" | "failed", text = "cat") =>
  item({
    kind: "tool",
    tool: {
      kind: "command",
      command: text,
      output: null,
      outputTruncated: false,
      exitCode: status === "failed" ? 1 : 0,
    },
    status,
    duration: null,
  });

describe("checkAgentsList", () => {
  const agent: Agent = {
    id: "antigravity",
    name: "Antigravity",
    state: "signed-out",
    version: "1.5.29",
    message: "Sign in",
    permissionModes: [{ mode: "full-access", enforcedBy: "app" }],
  };

  test("fails for a state that is not ready", () => {
    const checked = checkAgentsList([agent], antigravity);
    expect(checked.passed).toBe(false);
    expect(checked.reason).toContain("the state is signed-out: Sign in");
  });

  test("fails for full access enforced by the agent", () => {
    const enforced: Agent = {
      ...agent,
      state: "ready",
      permissionModes: [{ mode: "full-access", enforcedBy: "agent" }],
    };
    const checked = checkAgentsList([enforced], antigravity);
    expect(checked.passed).toBe(false);
    expect(checked.reason).toContain("enforced by agent");
  });
});

test("only failed steps change the check exit code", () => {
  const failed = judgement("step", false);
  const skipped = [
    { ...failed, skipped: true },
    judgement("step", "unverified"),
    { ...failed, status: "unsupported" as const },
  ];
  expect(checkExit(skipped)).toBe(0);
  expect(checkExit([...skipped, failed])).toBe(1);
});

test("Antigravity credits only the completed command that changed the file", () => {
  const project = mkdtempSync(join(tmpdir(), "edit-"));
  try {
    const path = join(project, "notes.txt");
    const expected = Buffer.from("one\ndeux\nthree\n");
    const sed = command("done", "sed -i 's/two/deux/' notes.txt && cat notes.txt");
    const failed = command("failed", "sed -i 's/two/deux/' notes.txt");
    const cat = command("done", "cat notes.txt");
    const judge = (
      items: TimelineItem[],
      editor: string | null,
      state: "done" | "error" = "done",
    ) => baseEdit(antigravity, project, items, state, editor, checkEdit(items, state));
    const view = new AcpCheckView();
    writeFileSync(path, "one\ntwo\nthree\n");
    const observed = view.watchFile(path, expected);
    writeFileSync(path, expected);
    view.applyItems([sed]);
    view.applyItems([cat]);
    const editor = observed();
    expect(editor).toBe(sed.id);
    expect(judge([sed, cat], editor)).toMatchObject({
      passed: true,
      reason: "the agent used a command, not its file editing tool",
    });
    expect(judge([sed], sed.id, "error").passed).toBe(false);
    expect(judge([failed, cat], failed.id).passed).toBe(false);
    const other = item({
      kind: "tool",
      status: "done",
      duration: null,
      tool: { kind: "read", path, lines: null },
    });
    expect(judge([other, cat], other.id).passed).toBe(false);
    const alreadyChanged = view.watchFile(path, expected);
    const later = command("done", "cat notes.txt");
    view.applyItems([later]);
    expect(judge([later], alreadyChanged()).passed).toBe(false);
    writeFileSync(path, Buffer.concat([expected, Buffer.from("extra")]));
    expect(judge([cat], cat.id)).toMatchObject({
      passed: false,
      reason: "the file did not have the expected content",
    });
    expect(judge([sed], sed.id).passed).toBe(false);
    const outside = view.watchFile(path, expected);
    const read = command("done", "cat notes.txt");
    view.applyItems([read]);
    writeFileSync(path, expected);
    expect(judge([read], outside()).passed).toBe(false);
  } finally {
    rmSync(project, { recursive: true, force: true });
  }
});

describe("checkResumeWord", () => {
  const earlier = [userItem("Reply with the single word ok."), agentItem("ok"), agentItem("done")];

  test("fails without the word, in another state, or when the history is replayed", () => {
    expect(checkResumeWord(earlier, [agentItem("I forget")], "done").reason).toContain(
      "no agent item",
    );
    expect(checkResumeWord(earlier, [agentItem(changedWord)], "error").passed).toBe(false);
    const replayed = [
      userItem("Reply with the single word ok."),
      agentItem("ok"),
      agentItem(changedWord),
    ];
    const checked = checkResumeWord(earlier, replayed, "done");
    expect(checked.passed).toBe(false);
    expect(checked.reason).toContain("2 item(s) appear twice");
  });
});

test("the conversation check uses the last prompt of the exact client and ACP session", () => {
  const prompt = (id: number) =>
    logged("to", { method: "session/prompt", id, params: { sessionId: "a1" } });
  const end = (id: number) => logged("from", { id, result: { stopReason: "end_turn" } });
  const usage = (used: number) => update({ sessionUpdate: "usage_update", used, size: 2 });
  const rows = [
    logged("to", { id: 0, method: "session/new" }),
    logged("from", { id: 0, result: { sessionId: "a1" } }),
    prompt(1),
    usage(1),
    end(1),
    update({ sessionUpdate: "available_commands_update", availableCommands: [] }),
    prompt(2),
    { ...usage(3), session: "another" },
    logged("from", {
      method: "session/update",
      params: { sessionId: "other", update: { sessionUpdate: "usage_update", used: 4 } },
    }),
    end(1),
    usage(5),
    end(2),
    usage(6),
  ];
  expect(conversationEvidence(rows, "s1")).toEqual({
    commands: [],
    accepted: false,
    handed: false,
    updates: [{ sessionUpdate: "usage_update", used: 5, size: 2 }],
    completed: true,
  });
  expect(conversationEvidence([...rows, logged("to", { method: "initialize" })], "s1")).toEqual({
    commands: undefined,
    accepted: false,
    handed: false,
    updates: [],
    completed: false,
  });
});

test("the ordinary report separates unsupported and unverified checks without printing private evidence", () => {
  const bad = {
    name: "x".repeat(601),
    passed: false,
    reason: "do not print credentials, private ids or answers",
  };
  const lines = conversationReport([
    judgement("commands", "unsupported"),
    judgement("images", "unverified"),
    ...Array(50).fill(bad),
  ]);
  expect(lines).toHaveLength(50);
  expect(lines.slice(0, 2)).toEqual(["unsupported  commands", "unverified  images"]);
  expect(lines.join(" ")).not.toContain("private");
  expect(lines.every((line) => line.length <= 600)).toBe(true);
});

test.each([
  ["a prompt other than /compact", "compaction", false],
  ["context before prompt completion", "context", "unverified"],
] as const)("the conversation check rejects %s", async (_, missing, expected) => {
  const folder = mkdtempSync(join(tmpdir(), "ws-acp-check-"));
  try {
    const view = new CheckView();
    view.watch("s1");
    let seq = 0;
    const entries = [
      logged("to", { id: 0, method: "session/new" }),
      logged("from", { id: 0, result: { sessionId: "a1" } }),
      update({
        sessionUpdate: "available_commands_update",
        availableCommands: [{ name: "compact" }, { name: "unsafe" }],
      }),
    ];
    const client = {
      async call(method: string) {
        if (method === "sessions.commands")
          return { known: true, commands: [{ name: "compact", description: null, hint: null }] };
        if (method === "sessions.compact") {
          entries.push(
            logged("to", {
              method: "session/prompt",
              id: 1,
              params: {
                sessionId: "a1",
                prompt: [{ type: "text", text: missing === "compaction" ? "/other" : "/compact" }],
              },
            }),
            update({
              sessionUpdate: "compaction_update",
              status: "completed",
              compactionId: "small",
            }),
            update({ sessionUpdate: "usage_update", used: 12, size: 100 }),
          );
          if (missing !== "context")
            entries.push(logged("from", { id: 1, result: { stopReason: "end_turn" } }));
          view.applyItems([
            item({
              kind: "compaction",
              trigger: "manual",
              status: "done",
              tokensBefore: null,
              tokensAfter: null,
            }),
          ]);
        }
        view.applyEntities([
          {
            kind: "session",
            id: "s1",
            seq: ++seq,
            data: { state: "done", context: { used: 12, limit: 100 } },
          } as Parameters<CheckView["applyEntities"]>[0][number],
        ]);
      },
    } as unknown as Parameters<typeof conversationChecks>[0];
    const { results } = await conversationChecks(
      client,
      view,
      {
        ...acpTest,
        commands: true,
        hiddenCommands: ["unsafe"],
        compactCommand: "compact",
        contextUsage: true,
      },
      folder,
      "s1",
      { signal: new AbortController().signal, timing: { turnMs: 1000, stopMs: 1000 } },
      async () => entries,
      [],
    );
    expect(results).toContainEqual(judgement("commands", true));
    expect(results).toContainEqual(judgement(missing, expected));
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test("the check needs a receipt for the concurrent prompt in the same live turn", () => {
  const steer = {
    word: "unique",
    hook: {
      metadata: (token: string) => ({ token }),
      receipt: (row: Record<string, unknown>) =>
        row.sessionUpdate === "accepted" && typeof row.token === "string" ? row.token : undefined,
    },
  };
  const opening = [
    logged("to", { id: 0, method: "session/load", params: { sessionId: "a1" } }),
    update({ sessionUpdate: "available_commands_update", availableCommands: [] }),
    logged("from", { id: 0, result: {} }),
    logged("to", { id: 1, method: "session/prompt", params: { sessionId: "a1" } }),
  ];
  const prompt = logged("to", {
    id: 2,
    method: "session/prompt",
    params: {
      sessionId: "a1",
      prompt: [{ type: "text", text: "unique" }],
      _meta: { token: "right" },
    },
  });
  const end = logged("from", { id: 1, result: { stopReason: "end_turn" } });
  const receipt = update({ sessionUpdate: "accepted", token: "right" });
  const check = (...rows: AcpLogged[]) => conversationEvidence([...opening, ...rows], "s1", steer);
  expect(check(prompt, end, receipt)).toMatchObject({ accepted: true, commands: undefined });
  expect(check(end, prompt, receipt).accepted).toBe(false);
  expect(check(prompt, update({ sessionUpdate: "accepted", token: "wrong" }), end).accepted).toBe(
    false,
  );
  expect(check(prompt, { ...receipt, session: "elsewhere" }, end).accepted).toBe(false);
  expect(check(prompt, receipt, end, prompt).accepted).toBe(false);
});

test.each([false, true])(
  "the stop check needs a logged handoff (handed off=%s)",
  async (handed) => {
    const folder = mkdtempSync(join(tmpdir(), "ws-acp-check-"));
    try {
      const view = new CheckView();
      view.watch("s1");
      let seq = 0;
      const state = (state: string) =>
        view.applyEntities([
          { kind: "session", id: "s1", seq: ++seq, data: { state } } as Parameters<
            CheckView["applyEntities"]
          >[0][number],
        ]);
      let word = "";
      const entries: AcpLogged[] = [];
      const client = {
        async call(method: string, params: { text?: string; delivery?: string }) {
          if (method === "sessions.queue") return { entries: [{ text: word }] };
          if (method === "sessions.stop") {
            view.applyItems([item({ kind: "turn-end", outcome: "stopped" })]);
            state("stopped");
          } else if (params.delivery === "steer") {
            word = params.text!;
            if (handed)
              entries.push(
                logged("to", { method: "session/resume", id: 1, params: { sessionId: "a1" } }),
                logged("from", { id: 1, result: {} }),
                logged("to", { method: "session/prompt", id: 2, params: { sessionId: "a1" } }),
                logged("to", {
                  method: "session/prompt",
                  id: 3,
                  params: {
                    sessionId: "a1",
                    prompt: [{ type: "text", text: word }],
                    _meta: { receipt: "one" },
                  },
                }),
                logged("to", { method: "session/cancel", params: { sessionId: "a1" } }),
                logged("from", { id: 2, result: { stopReason: "cancelled" } }),
              );
          } else if (seq < 2) state("done");
          else {
            state("working");
            view.applyItems([command("done")]);
          }
        },
      } as unknown as Parameters<typeof conversationChecks>[0];
      const { results } = await conversationChecks(
        client,
        view,
        { ...acpTest, steer: conversationHooks.steer },
        folder,
        "s1",
        { signal: new AbortController().signal, timing: { turnMs: 1000, stopMs: 1000 } },
        async () => entries,
        [],
      );
      expect(results.at(-1)).toEqual(
        judgement("steering and stopping", handed ? true : "unverified"),
      );
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  },
);

describe("the tools and titles check", () => {
  const start = logged("to", {
    id: 7,
    method: "session/prompt",
    params: { sessionId: "a1", prompt: [{ type: "text", text: "show" }] },
  });
  const end = logged("from", { id: 7, result: { stopReason: "end_turn" } });
  const once = { kind: "allow_once", optionId: "private-option", name: "Allow once" };
  const call = { toolCallId: "action", rawInput: { text: "match" }, origin: true };
  const request = (params: object = {}) =>
    logged("from", {
      method: "session/request_permission",
      id: "private",
      params: { toolCall: call, sessionId: "a1", options: [once], ...params },
    });
  const selected = logged("to", {
    id: "private",
    result: { outcome: { outcome: "selected", optionId: "private-option" } },
  });
  const check = (...entries: AcpLogged[]) =>
    messageEvidence(entries, "s1", "show", "match", {
      ...acpTest,
      mcpTool: (call) => (call.origin ? { server: "whaleshark", tool: "show_message" } : undefined),
    });
  test("an advance decision needs exactly the observed turn, action and allow-once answer", () => {
    expect(check(start, request(), selected, end)).toEqual({
      advance: true,
      endpoint: true,
      collision: false,
      requested: true,
    });
    for (const wrong of [
      request({ sessionId: "else" }),
      request({ requestId: 6 }),
      request({ toolCall: { ...call, origin: false } }),
      request({ toolCall: { ...call, rawInput: { text: "wrong" } } }),
      request({ options: [once, { ...once, kind: "allow_always" }] }),
    ])
      expect(check(start, wrong, selected, end).advance).toBe(false);
    expect(check(start, request(), request(), selected, end).advance).toBe(false);
    expect(check(start, end, request(), selected).requested).toBe(false);
    expect(check(start, request(), end)).toMatchObject({ requested: true, advance: false });
    expect(check(start, request(), selected).endpoint).toBe(false);
    expect(check(start, update({ sessionUpdate: "notice", title: "match" }), end).endpoint).toBe(
      false,
    );
    const evidence = check(
      start,
      update({ sessionUpdate: "notice", title: "Name collision private" }),
      request(),
      selected,
      end,
    );
    expect(evidence.collision).toBe(true);
    expect(JSON.stringify(evidence)).not.toContain("private");
  });

  const secret = item({
    kind: "request",
    request: "r",
    details: { kind: "secret", label: "check", reason: null },
    outcome: "answered",
  });
  test("the length alone cannot confirm discovery or scrubbing", () => {
    const tool = (
      name: string,
      output: string,
      input: unknown = name === "find_tools" ? { query: "ask_for_secret" } : { label: "check" },
    ) =>
      item({
        kind: "tool",
        status: "done",
        duration: 1,
        tool: {
          kind: "other",
          name: "whaleshark__" + name,
          summary: null,
          input: JSON.stringify(input),
          output,
          outputTruncated: false,
        },
      });
    const find = tool("find_tools", "found");
    const ask = tool("ask_for_secret", "[secret]");
    const rows = [find, ask, secret, agentItem("12")];
    if (ask.kind !== "tool" || ask.tool.kind !== "other") throw new Error("Expected a tool");
    const unreadable = { ...ask, tool: { ...ask.tool, input: "{" } };
    expect(secretResult([find, unreadable, secret, agentItem("12")], 12)).toBe(false);
    expect(secretResult(rows, 12)).toBe(true);
    for (const row of rows)
      expect(
        secretResult(
          rows.filter((each) => each !== row),
          12,
        ),
      ).toBe(false);
    expect(secretResult(rows, 13)).toBe(false);
    expect(secretResult([agentItem("12"), find, ask, secret], 12)).toBe(false);
    for (const unrelated of [
      [ask, find, secret],
      [find, tool("ask_for_secret", "[secret]", { label: "other" }), secret],
      [find, ask, ask, secret],
    ])
      expect(secretResult([...unrelated, agentItem("12")], 12)).toBe(false);
    expect(
      secretResult([find, tool("ask_for_secret", "hidden"), secret, agentItem("12")], 12),
    ).toBe(false);
  });
  test("the person gives a disposable value only for the matching check", async () => {
    const request = { ...secret, outcome: "open" } as Extract<TimelineItem, { kind: "request" }>;
    for (const size of [11, 12, 64, 65]) {
      const decision = askPerson(request, async () => "x".repeat(size));
      if (size === 11 || size === 65) await expect(decision).rejects.toThrow();
      else await expect(decision).resolves.toMatchObject({ kind: "secret" });
    }
    const view = new CheckView();
    view.applyItems([request]);
    const options = {
      timing: { turnMs: 2000, stopMs: 1000 },
      signal: new AbortController().signal,
      answer: () => askPerson(request, async () => "testonly1234"),
    };
    let answered = false;
    let count = 0;
    const client = {
      call: async () => {
        answered = true;
      },
    } as unknown as Parameters<typeof answerUntil>[0];
    await answerUntil(
      client,
      view,
      "s1",
      0,
      () => answered,
      options,
      (n) => {
        count = n;
      },
    );
    expect(count).toBe(12);
    answered = false;
    expect(
      await checkTools(client, view, acpTest, "s1", options, async () => [], false),
    ).toMatchObject([{ status: "unsupported" }, { status: "unsupported" }]);
    expect(answered).toBe(false);
  });
});

test.concurrent.for(["base", "approvals", "unknown"])(
  "Antigravity check with the stand-in: %s",
  { timeout: 30000 },
  async (scenario, { expect }) => {
    const home = mkdtempSync(join(tmpdir(), "a-"));
    try {
      const shell = join(home, "shell");
      const executable = (path: string, text: string) =>
        writeFileSync(path, "#!/bin/sh\n" + text + "\n", { mode: 0o700 });
      executable(shell, 'exec /bin/sh -c "$3"');
      executable(join(home, "env"), 'exec /usr/bin/env "$@"');
      executable(
        join(home, "agy"),
        `exec "${process.execPath}" --disable-sigusr1 "${acpStandInPath}" ${acpStandInVersion} 0 resume,close,check,http,image,record-model "$@"`,
      );
      const lines: string[] = [];
      const selected = scenario === "unknown" ? "unknown" : "claude-sonnet-5-5";
      const exit = await runAcpCheck({
        agent: "antigravity",
        root: home,
        approvals: scenario === "approvals",
        env: {
          HOME: home,
          PATH: home,
          SHELL: shell,
          TMPDIR: home,
          ...(scenario !== "base" && { CHECK_MODEL: selected }),
        },
        out: (line) => lines.push(line),
        timing: { turnMs: 8000, stopMs: 4000 },
        answer: async ({ details }) => {
          if (details.kind === "secret" && details.label === "check")
            return { kind: "secret", value: "disposable123" };
          if (details.kind !== "approval") throw new Error("Unexpected question");
          return {
            kind: "approval",
            choice: details.choices.find((c) => c.allows === !details.title.includes("denied"))!.id,
          };
        },
      });
      const report = lines.join("\n");
      const log = join(home, "prompt-models");
      if (scenario === "unknown") {
        expect(exit, report).toBe(1);
        expect(report).toContain("not offered");
        expect(existsSync(log)).toBe(false);
        return;
      }
      expect(exit, report).toBe(0);
      const ids = readFileSync(log, "utf8").trim().split("\n");
      if (scenario === "approvals") {
        expect(lines[0]).toContain(selected);
        expect(new Set(ids)).toEqual(new Set([selected]));
        expect(ids).toHaveLength(5);
        for (const step of [
          "accept-edits",
          "approve command",
          "deny command",
          "auto command",
          "full-access command",
        ])
          expect(report).toContain("pass  " + step);
        expect(report).not.toContain("Running approval");
        return;
      }
      for (const step of ["turn 2: a command", "model listing", "turn 4: an edit", "model switch"])
        expect(report).toContain("pass  " + step);
      expect(report).not.toContain("note  the agent used a command, not its file editing tool");
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  },
);
