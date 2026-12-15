import { Interface } from "node:readline/promises";
import { acpStandInPath, acpStandInVersion } from "../apps/server/src/test-setups.ts";
import { existsSync, readFileSync, writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { messageEvidence, refined, secretResult, checkTools } from "./acp-tools-check.ts";
import { askPerson, answerUntil } from "./acp-approvals-check.ts";
import { checkEdit, CheckView } from "./claude-code-check.ts";
import { acpTest, conversationHooks } from "../apps/server/src/test-acp-hooks.ts";
import { describe, expect, test, vi, onTestFinished } from "vite-plus/test";
import {
  attachmentAnswer,
  conversationEvidence,
  conversationChecks,
  conversationReport,
  judgement,
  reportedModel,
} from "./acp-conversation-check.ts";
import { antigravity } from "../apps/server/src/antigravity.ts";
import type { Agent, ItemContent, TimelineItem } from "../packages/protocol/src/index.ts";
import {
  runAcpCheck,
  checkExit,
  confirmedReplacement,
  grokEdit,
  baseEdit,
  AcpCheckView,
  modelListFailure,
  changedWord,
  checkAgentsList,
  checkCommand,
  checkedAgents,
  checkResumeWord,
  defaultAgentId,
  formatReport,
  hashBytes,
  hashChanges,
  hashFiles,
  permissionNotes,
  permissionObservations,
  prompts,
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

describe("the checked agents", () => {
  test("Antigravity is the default, with its own hook set and configuration files", () => {
    expect(defaultAgentId).toBe("antigravity");
    expect(checkedAgents[defaultAgentId]?.hooks).toBe(antigravity);
    expect(checkedAgents[defaultAgentId]?.configFiles).toEqual([
      ".gemini/antigravity-cli/settings.json",
      ".gemini/config/mcp_config.json",
    ]);
  });

  test("the prompts ask for nothing beyond the one file", () => {
    expect(prompts.command).toContain("cat notes.txt");
    expect(prompts.edit).toContain(changedWord);
    expect(prompts.resume).toBe("Reply with the new word you put in the file, and nothing else.");
  });
});

describe("readAcpRawLog", () => {
  test("tells what the agent wrote from what the adapter sent, in file order", () => {
    const log = readAcpRawLog([
      file(
        toAgent("s1", { jsonrpc: "2.0", id: 1, method: "initialize" }),
        fromAgent("s1", { jsonrpc: "2.0", id: 1, result: {} }),
      ),
      file(
        `${time} s1 [${json({ method: "session/update" })},${json({ method: "session/update" })}]`,
        `${time} s1 stderr: noise`,
        `${time} s1 {"cut`,
        `${time} s1 ${"x".repeat(5)}…`,
        "garbage",
      ),
    ]);
    expect(log.entries.map((entry) => entry.direction)).toEqual(["to", "from", "from", "from"]);
    expect(log.stderrLines).toBe(1);
    expect(log.cutEntries).toBe(1);
    expect(log.otherEntries).toBe(2);
  });
});

describe("tallyAcp", () => {
  test("counts the update types the adapter does not map, but not the ones it does", () => {
    const tally = tallyAcp([
      update({ sessionUpdate: "agent_message_chunk" }),
      update({ sessionUpdate: "tool_call", toolCallId: "t1" }),
      update({ sessionUpdate: "notice" }),
      update({ sessionUpdate: "available_commands_update" }),
      update({ sessionUpdate: "available_commands_update" }),
      update({ sessionUpdate: "plan" }),
      update({}),
    ]);
    expect([...tally.updates]).toEqual([
      ["available_commands_update", 2],
      ["plan", 1],
      ["(no type)", 1],
    ]);
  });

  test("counts a tool kind once for each tool call, from its last kind", () => {
    const tally = tallyAcp([
      update({ sessionUpdate: "tool_call", toolCallId: "t1", kind: "think" }),
      update({ sessionUpdate: "tool_call_update", toolCallId: "t1" }),
      update({ sessionUpdate: "tool_call", toolCallId: "t2", kind: "execute" }),
      update({ sessionUpdate: "tool_call", toolCallId: "t3" }),
      update({ sessionUpdate: "tool_call_update", toolCallId: "t3", kind: "switch_mode" }),
      update({ sessionUpdate: "tool_call", toolCallId: "t4", kind: "think" }),
    ]);
    expect([...tally.toolKinds].sort(([a], [b]) => a.localeCompare(b))).toEqual([
      ["switch_mode", 1],
      ["think", 2],
    ]);
  });

  test("counts request methods the adapter declined and notifications it dropped", () => {
    const tally = tallyAcp([
      logged("from", { jsonrpc: "2.0", id: 4, method: "fs/read_text_file" }),
      logged("from", { jsonrpc: "2.0", id: 5, method: "fs/read_text_file" }),
      logged("from", { jsonrpc: "2.0", id: 6, method: "session/request_permission" }),
      logged("from", { jsonrpc: "2.0", method: "$/log" }),
      logged("from", { jsonrpc: "2.0", id: 1, result: {} }),
      logged("to", { jsonrpc: "2.0", id: 7, method: "session/prompt" }),
    ]);
    expect([...tally.requests]).toEqual([["fs/read_text_file", 2]]);
    expect([...tally.notifications]).toEqual([["$/log", 1]]);
  });

  test("keeps a bounded number of distinct names", () => {
    const entries = Array.from({ length: 500 }, (_, n) => update({ sessionUpdate: `type-${n}` }));
    expect(tallyAcp(entries).updates.size).toBeLessThanOrEqual(201);
  });
});

describe("permissionObservations", () => {
  const request = logged("from", {
    jsonrpc: "2.0",
    id: 9,
    method: "session/request_permission",
    params: {
      options: [
        { optionId: "yes", kind: "allow_once" },
        { optionId: "always", kind: "allow_always" },
        { optionId: "no", kind: "reject_once" },
      ],
    },
  });

  test("names the kind of the option the adapter answered with", () => {
    const seen = permissionObservations([
      request,
      logged("to", {
        jsonrpc: "2.0",
        id: 9,
        result: { outcome: { outcome: "selected", optionId: "yes" } },
      }),
    ]);
    expect(seen).toEqual([
      { offered: ["allow_once", "allow_always", "reject_once"], chosen: "allow_once" },
    ]);
    expect(permissionNotes(seen)).toEqual([
      "permission request 1 offered allow_once, allow_always, reject_once; the adapter chose allow_once",
    ]);
  });

  test("reports a cancelled answer, an answer that was not logged, and no request", () => {
    const cancelled = permissionObservations([
      request,
      logged("to", { jsonrpc: "2.0", id: 9, result: { outcome: { outcome: "cancelled" } } }),
    ]);
    expect(cancelled[0]?.chosen).toBe("cancelled");
    expect(permissionObservations([request])[0]?.chosen).toBeUndefined();
    expect(permissionNotes(permissionObservations([]))).toEqual(["no permission request came"]);
  });

  test("does not take an answer to another request or from the agent", () => {
    const seen = permissionObservations([
      request,
      logged("from", { jsonrpc: "2.0", id: 9, result: { outcome: { outcome: "cancelled" } } }),
      logged("to", { jsonrpc: "2.0", id: 10, result: { outcome: { outcome: "cancelled" } } }),
    ]);
    expect(seen[0]?.chosen).toBeUndefined();
  });
});

describe("readHandshake", () => {
  const entries: AcpLogged[] = [
    logged("to", { jsonrpc: "2.0", id: 0, method: "initialize" }),
    logged("from", {
      jsonrpc: "2.0",
      id: 0,
      result: {
        protocolVersion: 1,
        agentCapabilities: { loadSession: true },
        authMethods: [{ id: "login", name: "Log in" }],
      },
    }),
    logged("to", { jsonrpc: "2.0", id: 1, method: "session/new" }),
    logged("from", {
      jsonrpc: "2.0",
      id: 1,
      result: {
        sessionId: "agent-1",
        modes: {
          currentModeId: "accept-edits",
          availableModes: [{ id: "accept-edits", name: "x" }, { id: "plan" }],
        },
        configOptions: [{ id: "model", type: "select", category: "model" }, { id: "x" }],
      },
    }),
    logged("to", {
      jsonrpc: "2.0",
      id: 2,
      method: "session/resume",
      params: { sessionId: "agent-1" },
    }),
    logged("to", {
      jsonrpc: "2.0",
      id: 3,
      method: "session/load",
      params: { sessionId: "agent-2" },
    }),
  ];

  test("reads the capabilities, the modes, the config options and the session ids", () => {
    expect(readHandshake(entries)).toEqual({
      protocolVersion: "1",
      capabilities: '{"loadSession":true}',
      authMethods: ["login"],
      modes: ["accept-edits", "plan"],
      currentMode: "accept-edits",
      configOptions: ["model (select, model)", "x"],
      agentSessions: ["agent-1", "agent-2"],
    });
  });

  test("answers only count for the request that was sent with the same id", () => {
    const seen = readHandshake([
      logged("from", { jsonrpc: "2.0", id: 0, result: { protocolVersion: 1 } }),
    ]);
    expect(seen.protocolVersion).toBeUndefined();
  });

  test("reads an empty log, and bounds the session ids", () => {
    expect(readHandshake([]).agentSessions).toEqual([]);
    const many = Array.from({ length: 100 }, (_, n) =>
      logged("to", {
        jsonrpc: "2.0",
        id: n,
        method: "session/load",
        params: { sessionId: `a${n}` },
      }),
    );
    expect(readHandshake(many).agentSessions).toHaveLength(20);
  });
});

describe("the configuration file hashes", () => {
  const read = (files: Record<string, string>) => async (path: string) =>
    path in files ? new TextEncoder().encode(files[path]) : undefined;

  test("hashes with SHA-256 and gives undefined for a missing file", async () => {
    expect(hashBytes(new TextEncoder().encode("abc"))).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
    const hashes = await hashFiles(["/a", "/b"], read({ "/a": "abc" }));
    expect(hashes.get("/a")).toHaveLength(64);
    expect(hashes.get("/b")).toBeUndefined();
  });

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
  const agent = (over: Partial<Agent> = {}): Agent => ({
    id: "antigravity",
    name: "Antigravity",
    state: "ready",
    version: "1.5.29",
    message: null,
    permissionModes: [{ mode: "full-access", enforcedBy: "app" }],
    ...over,
  });

  test("passes for a ready agent with a version and full access enforced by the app", () => {
    expect(checkAgentsList([agent()], antigravity)).toMatchObject({ passed: true });
  });

  test.each([
    [[], "is not listed"],
    [[agent({ state: "signed-out", message: "Sign in" })], "the state is signed-out: Sign in"],
    [[agent({ version: null })], "no version"],
    [
      [agent({ permissionModes: [{ mode: "full-access", enforcedBy: "agent" }] })],
      "enforced by agent",
    ],
    [[agent({ permissionModes: [] })], "not offered"],
  ] as [Agent[], string][])("fails: %#", (agents, reason) => {
    const checked = checkAgentsList(agents, antigravity);
    expect(checked.passed).toBe(false);
    expect(checked.reason).toContain(reason);
  });
});

describe("checkCommand", () => {
  test("passes with a done command item and the state done", () => {
    expect(checkCommand([command("done")], "done").passed).toBe(true);
  });

  test("fails without a command item, with one that is not done, or in another state", () => {
    expect(checkCommand([agentItem("read")], "done").reason).toContain("no command item");
    expect(checkCommand([command("declined")], "done").reason).toContain("is done");
    expect(checkCommand([command("done")], "error").passed).toBe(false);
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

test("replacement requires a successful prompt, opening evidence and full-access state", () => {
  expect(confirmedReplacement(true, true, "full-access")).toBe(true);
  expect(confirmedReplacement(false, true, "full-access")).toBe(false);
  expect(confirmedReplacement(true, false, "full-access")).toBe(false);
  expect(confirmedReplacement(true, true, "auto")).toBe(false);
});

test("only the command that produced the final contents can pass a completed edit turn", () => {
  const project = mkdtempSync(join(tmpdir(), "edit-"));
  try {
    const path = join(project, "notes.txt");
    const view = new AcpCheckView();
    const expected = Buffer.from("one\ndeux\nthree\n");
    const observed = view.watchFile(path, expected);
    const ls = command("done");
    const failed = command("declined");
    const other = item({
      kind: "tool",
      status: "done",
      duration: null,
      tool: { kind: "read", path, lines: null },
    });
    const edit = item({
      kind: "tool",
      status: "done",
      duration: null,
      tool: {
        kind: "edit",
        changesOmitted: 0,
        changes: [
          {
            path,
            change: "modified",
            binary: false,
            linesOmitted: 0,
            hunks: [{ oldStart: 1, newStart: 1, lines: [{ kind: "added", text: "deux" }] }],
          },
        ],
      },
    });
    writeFileSync(path, expected);
    view.applyItems([failed, ls]);
    expect(observed()).toBe(failed.id);
    expect(grokEdit(project, [ls], "done", ls.id).passed).toBe(true);
    expect(grokEdit(project, [edit, ls], "done", ls.id).reason).not.toContain("used a command");
    expect(grokEdit(project, [ls], "error", ls.id).passed).toBe(false);
    expect(grokEdit(project, [ls], "done", "unrelated").passed).toBe(false);
    for (const tool of [failed, other, agentItem("ls")])
      expect(grokEdit(project, [tool, ls], "done", tool.id).passed).toBe(false);
    writeFileSync(path, "unchanged");
    expect(grokEdit(project, [ls], "done", ls.id).passed).toBe(false);
    expect(grokEdit(project, [edit], "done", edit.id).passed).toBe(false);
  } finally {
    rmSync(project, { recursive: true, force: true });
  }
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

  test("passes when the reply holds the changed word and nothing is repeated", () => {
    const items = [userItem(prompts.resume), agentItem("Deux.")];
    expect(checkResumeWord(earlier, items, "done")).toMatchObject({ passed: true });
  });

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

  test("fails when a tool call, thinking or a notice is repeated, and not when a new one is added", () => {
    const item = (fields: object) =>
      ({ id: "x", seq: 1, rev: 1, time: 1, ...fields }) as unknown as TimelineItem;
    const tool = (command: string, seq: number) =>
      item({
        seq,
        kind: "tool",
        status: "done",
        duration: seq,
        tool: { kind: "command", command, output: null, outputTruncated: false, exitCode: 0 },
      });
    const thinking = (text: string) => item({ kind: "thinking", text, streaming: false });
    const notice = (text: string) => item({ kind: "notice", text });
    const before = [tool("ls", 1), thinking("hm"), notice("Heads up")];
    const reply = agentItem(changedWord);
    for (const repeated of [tool("ls", 2), thinking("hm"), notice("Heads up")]) {
      expect(checkResumeWord(before, [repeated, reply], "done").reason).toContain(
        "1 item(s) appear twice",
      );
    }
    const fresh = [tool("pwd", 2), thinking("so"), notice("Done"), reply];
    expect(checkResumeWord(before, fresh, "done").passed).toBe(true);
  });
});

describe("toolCallShapes", () => {
  test("shows each tool call's field names, types and kinds, and none of its text", () => {
    const shapes = toolCallShapes([
      update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "private" } }),
      update({
        sessionUpdate: "tool_call",
        toolCallId: "t1",
        kind: "edit",
        title: "private",
        content: [{ type: "diff", path: "private", oldText: null, newText: "private" }],
      }),
      logged("from", {
        jsonrpc: "2.0",
        id: 1,
        method: "session/request_permission",
        params: { sessionId: "a1", toolCall: { toolCallId: "t1", rawInput: { Path: "private" } } },
      }),
      update({ sessionUpdate: "tool_call_update", toolCallId: "t2", status: "completed" }),
    ]);
    expect(shapes).toEqual([
      "call 1: {sessionUpdate: tool_call, toolCallId: string, kind: edit, title: string, " +
        "content: [{type: diff, path: string, oldText: null, newText: string}]}",
      "call 1, permission asked: {toolCallId: string, rawInput: {Path: string}}",
      "call 2: {sessionUpdate: tool_call_update, toolCallId: string, status: completed}",
    ]);
  });

  test("is bounded in calls, list items, fields and depth", () => {
    const call = (value: Record<string, unknown>) =>
      update({ sessionUpdate: "tool_call", toolCallId: "t", ...value });
    const many = (count: number) => Array.from({ length: count }, (_, n) => n);
    expect(toolCallShapes(many(60).map(() => call({})))).toHaveLength(50);
    const [list = "", wide = "", deep = ""] = toolCallShapes([
      call({ content: many(9) }),
      call({ rawInput: Object.fromEntries(many(25).map((n) => [`f${n}`, n])) }),
      call({ rawInput: { a: { b: { c: { d: { e: 1 } } } } } }),
    ]);
    expect(list.match(/number/g)).toHaveLength(8);
    expect(wide.match(/number/g)).toHaveLength(24);
    expect(deep).toContain("{a: {b: {c: {d: {…}}}}}");
  });
});

describe("formatReport", () => {
  const handshake = readHandshake([]);
  const base = {
    agent: "Antigravity",
    version: "1.5.29",
    results: [{ name: "turn 1: a reply", passed: false, reason: "no agent item" }],
    handshake,
    notes: ["no permission request came"],
    tally: tallyAcp([update({ sessionUpdate: "plan" })]),
    toolShapes: ["call 1: {kind: edit}"],
    configChanges: [],
    configFiles: ["/h/a.json"],
    reading: { entries: [], stderrLines: 2, cutEntries: 0, otherEntries: 1 },
  };

  test("prints every part of the report", () => {
    const text = formatReport(base).join("\n");
    expect(text).toContain("Antigravity version: 1.5.29");
    expect(text).toContain("FAIL  turn 1: a reply: no agent item");
    expect(text).toContain("Update types the adapter dropped:\n  plan: 1");
    expect(text).toContain("Shapes of the tool calls the agent sent:\n  call 1: {kind: edit}");
    expect(text).toContain("Request methods the adapter declined:\n  none");
    expect(text).toContain("Configuration files unchanged: /h/a.json");
    expect(text).toContain("Sessions left in the agent's own history: none");
    expect(text).toContain("0 messages, 2 stderr lines");
  });

  test("names a configuration file that changed", () => {
    const text = formatReport({ ...base, configChanges: ["/h/a.json changed"] }).join("\n");
    expect(text).toContain("Configuration files changed: /h/a.json changed");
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

test("the conversation check judges only agent answers and the capabilities under test", () => {
  const model = {
    id: "a",
    name: "A",
    default: true,
    description: null,
    thinkingLevels: [],
    defaultThinkingLevel: null,
  };
  expect(reportedModel([agentItem("A")], model)).toBe(false);
  expect(
    reportedModel(
      [item({ kind: "agent", model: "A", author: "Ada", text: "x", streaming: false })],
      model,
    ),
  ).toBe(true);
  expect(attachmentAnswer([userItem("red periwinkle nautilus")], true, true)).toBe(false);
  expect(attachmentAnswer([agentItem("red nautilus")], true, true)).toBe(false);
  expect(attachmentAnswer([agentItem("red nautilus")], true, false)).toBe(true);
  expect(attachmentAnswer([agentItem("red periwinkle nautilus")], true, true)).toBe(true);
  expect(attachmentAnswer([agentItem("red periwinkle nautiluses")], true, true)).toBe(false);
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
  ["an unadvertised hidden command", "hidden commands", "unverified"],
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
        availableCommands:
          missing === "hidden commands"
            ? [{ name: "compact" }]
            : [{ name: "compact" }, { name: "unsafe" }],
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
      { ...request(), session: "other" },
      request({ sessionId: "else" }),
      request({ requestId: 6 }),
      request({ _meta: { requestId: 6 } }),
      request({ toolCall: { ...call, origin: false } }),
      request({ toolCall: { ...call, toolCallId: "" } }),
      request({ toolCall: { ...call, rawInput: { text: "wrong" } } }),
      request({ options: [once, once] }),
      request({ options: [once, { ...once, kind: "allow_always" }] }),
      request({ options: [{ ...once, kind: "allow_always" }] }),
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

  test("a cancelled permission cannot borrow the reply to a reused RPC id", () => {
    const other = request({
      toolCall: { ...call, toolCallId: "other", rawInput: { text: "other" } },
    });
    for (const cancel of [
      logged("to", { id: "private", result: { outcome: { outcome: "cancelled" } } }),
      logged("from", { method: "$/cancel_request", params: { requestId: "private" } }),
      logged("to", { id: "private", error: { code: -32603, message: "cancelled" } }),
    ]) {
      expect(check(start, request(), cancel, other, selected, end).advance).toBe(false);
      expect(check(start, request(), cancel, selected, end).advance).toBe(false);
    }
    expect(check(start, request(), other, selected, end).advance).toBe(false);
    for (const id of ["", undefined, 0]) {
      const withId = (row: AcpLogged) => ({ ...row, message: { ...row.message, id } });
      expect(check(start, withId(request()), withId(selected), end).advance).toBe(id === 0);
    }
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
    for (const input of [null, "{"]) {
      const invalid = { ...ask, tool: { ...ask.tool, input } };
      expect(secretResult([find, invalid, secret, agentItem("12")], 12)).toBe(false);
    }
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
      [find, secret, ask],
      [secret, find, ask],
      [find, tool("ask_for_secret", "[secret]", { label: "other" }), secret],
      [tool("find_tools", "found", { query: "other" }), ask, secret],
      [find, ask, ask, secret],
      [find, ask, secret, secret],
      [find, tool("ask_for_secret", "[secret]", null), secret],
    ])
      expect(secretResult([...unrelated, agentItem("12")], 12)).toBe(false);
    expect(
      secretResult([find, tool("ask_for_secret", "hidden"), secret, agentItem("12")], 12),
    ).toBe(false);
  });
  test("a title must refine the initial text", () => {
    expect(refined(prompts.reply, prompts.reply)).toBe(false);
    expect(refined("ok", prompts.reply)).toBe(false);
    expect(refined(undefined, prompts.reply)).toBe(false);
    expect(refined("Confirm the reply", prompts.reply)).toBe(true);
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

test.each([
  "base",
  "command-edit",
  "read-after-edit",
  "pinned",
  "approvals",
  "unknown",
  "usage",
  "no-auto",
  "no-grant",
  "listing-failed",
  "unpinned-failed",
  "approvals-failed",
  "usage-failed",
])(
  "Antigravity check with the stand-in: %s",
  async (scenario) => {
    const home = mkdtempSync(join(tmpdir(), "a-"));
    try {
      const shell = join(home, "shell");
      const executable = (path: string, text: string) =>
        writeFileSync(path, "#!/bin/sh\n" + text + "\n", { mode: 0o700 });
      executable(shell, 'exec /bin/sh -c "$3"');
      executable(join(home, "env"), 'exec /usr/bin/env "$@"');
      const setup: Record<string, string> = {
        "command-edit": "export STAND_IN_COMMAND_EDIT=1\n",
        "read-after-edit": "export STAND_IN_READ_AFTER_EDIT=1\n",
        "no-grant": "export STAND_IN_PREAUTHORISED=1\n",
      };
      if (scenario === "usage") {
        const question = vi.spyOn(Interface.prototype, "question").mockResolvedValue("yes");
        onTestFinished(() => question.mockRestore());
      }
      executable(
        join(home, "agy"),
        `if [ "$*" = "usage --json" ]; then echo '{"status":"SUCCESS","command":{"data":{"groups":[{"name":"Gemini","buckets":[{"window":"5h","remaining_fraction":0.4}]}]}}}'; exit 0; fi
${setup[scenario] ?? ""}exec "${process.execPath}" --disable-sigusr1 "${acpStandInPath}" ${acpStandInVersion} 0 resume,close,check,image,record-model${scenario.endsWith("-failed") ? ",listing-wrong-code" : ""}${scenario === "no-auto" ? ",no-auto" : ""} "$@"`,
      );
      const lines: string[] = [];
      const selected = scenario === "unknown" ? "unknown" : "claude-sonnet-5-5";
      const exit = await runAcpCheck({
        agent: "antigravity",
        root: home,
        approvals: scenario.startsWith("approvals") || scenario === "no-auto",
        usage: scenario.startsWith("usage"),
        env: {
          HOME: home,
          PATH: home,
          SHELL: shell,
          TMPDIR: home,
          ...(scenario !== "base" && scenario !== "unpinned-failed" && { CHECK_MODEL: selected }),
        },
        out: (line) => lines.push(line),
        timing: { turnMs: 8000, stopMs: 4000 },
        answer: async ({ details }) => {
          if (details.kind !== "approval") throw new Error("Unexpected question");
          return {
            kind: "approval",
            choice: details.choices.find((c) => c.allows === !details.title.includes("denied"))!.id,
          };
        },
      });
      const report = lines.join("\n");
      const log = join(home, "prompt-models");
      if (scenario.endsWith("-failed")) {
        expect(exit, report).toBe(0);
        expect(report).toContain("model list: Whaleshark could not list");
        const step =
          scenario === "usage-failed"
            ? "Short turn"
            : scenario === "approvals-failed"
              ? "deny command"
              : "turn 4: an edit";
        expect(report).toContain("unverified  " + step + ": model list:");
        expect(report).not.toMatch(/FAIL|not offered|pass  /u);
        expect(lines.every((l) => l.length <= 200)).toBe(true);
        expect(existsSync(log)).toBe(false);
        return;
      }
      if (scenario === "unknown") {
        expect(exit, report).toBe(1);
        expect(report).toContain("not offered");
        expect(existsSync(log)).toBe(false);
        return;
      }
      const ids = readFileSync(log, "utf8").trim().split("\n");
      if (scenario !== "base") {
        expect(lines[0]).toContain(selected);
        expect(new Set(ids)).toEqual(new Set([selected]));
        expect(report).not.toContain("model switch");
      }
      if (scenario === "no-grant") {
        expect(exit, report).toBe(1);
        expect(report).toContain("FAIL  turn 2: a command");
        return;
      }
      if (scenario === "no-auto") {
        expect(exit, report).toBe(0);
        expect(report).toContain("unverified  auto command: auto was refused at launch");
        expect(report).not.toContain("FAIL  auto command");
        expect(ids).toHaveLength(4);
        return;
      }
      expect(exit, report).toBe(0);
      if (scenario === "approvals") {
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
      } else if (scenario !== "usage") {
        expect(report).toContain("pass  turn 2: a command");
        expect(report).toContain("pass  model listing");
        expect(report).toContain("pass  turn 4: an edit");
        const note = "note  the agent used a command, not its file editing tool";
        if (scenario === "command-edit") expect(lines).toContain(note);
        else expect(report).not.toContain(note);
        if (scenario === "base") expect(report).toContain("pass  model switch");
      }
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  },
  30000,
);
