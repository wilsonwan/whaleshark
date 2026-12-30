import { PassThrough } from "node:stream";
import { afterEach, expect, test, vi } from "vite-plus/test";
import type { AdapterEvent, AdapterOpenOptions, AdapterSession } from "./adapter.ts";
import * as processes from "./agent-process.ts";
import * as versions from "./agent-versions.ts";
import { claudeCodeAdapter } from "./claude-code.ts";
import { readClaudeLimits } from "./claude-code-limits.ts";
import { plainText } from "./clean-text.ts";

const sessionId = "00000000-0000-4000-8000-000000000009";
const tools = {
  url: "http://127.0.0.1:9/mcp",
  token: "a".repeat(43),
  preAllowed: ["show_message"],
  servers: [],
};
const host = { name: "whaleshark", source: "dynamic", status: "connected" };
let session: AdapterSession | undefined;

afterEach(async () => {
  await session?.close();
  session = undefined;
  vi.restoreAllMocks();
});

type Initialization = "ready" | "missing flag" | "pending";

function fakeProcess(initialization: Initialization = "ready") {
  const sent: { type: string; request?: { subtype: string }; request_id?: string }[] = [];
  let launch!: processes.AgentProcessOptions;
  const send = (message: unknown) => launch.onOutput(JSON.stringify(message) + "\n");
  let ended = false;
  function exit(code: number) {
    if (ended) return;
    ended = true;
    launch.onExit({ code, signal: null });
  }
  const close = vi.fn(async () => exit(0));
  vi.spyOn(versions, "readProgramVersion").mockResolvedValue([2, 1, 345]);
  vi.spyOn(processes, "spawnAgentProcess").mockImplementation((options) => {
    launch = options;
    const stdin = new PassThrough();
    stdin.on("data", (data: Buffer) => {
      const message: (typeof sent)[number] = JSON.parse(data.toString());
      sent.push(message);
      const answer = (response: unknown) =>
        send({
          type: "control_response",
          response: { subtype: "success", request_id: message.request_id, response },
        });
      if (message.request?.subtype === "initialize") {
        if (initialization === "pending") return;
        answer({
          commands: [],
          models: [],
          output_style: "plain",
          hooks_applied: true,
          hook_on_failure_supported: true,
          ...(initialization === "ready" && { mcp_servers_applied: true }),
        });
      } else if (message.request?.subtype === "mcp_status") {
        answer({ mcpServers: [{ ...host, tools: [{ name: "show_message" }] }] });
      } else if (message.request?.subtype === "get_context_usage") {
        answer({ totalTokens: 14, rawMaxTokens: 200 });
      } else if (message.request?.subtype === "interrupt") {
        answer({ still_queued: [], cancelled: [] });
      } else if (message.request?.subtype === "set_permission_mode") {
        answer({ mode: "manual" });
      } else if (
        message.request?.subtype === "set_model" ||
        message.request?.subtype === "apply_flag_settings"
      ) {
        answer({});
      } else if (message.request?.subtype === "get_usage") {
        answer({
          subscription_type: "pro",
          rate_limits_available: true,
          rate_limits: {
            five_hour: { utilization: 100, utilization_precise: 99.9 },
            seven_day: { utilization: 32, utilization_precise: 32.2 },
            seven_day_sonnet: { utilization: 8, utilization_precise: -1 },
            seven_day_opus: { utilization: 15, utilization_precise: null },
            model_scoped: [{ display_name: "Small", utilization: 18, utilization_precise: 17.6 }],
          },
        });
      }
    });
    return {
      stdin,
      started: Promise.resolve(),
      pauseOutput: vi.fn(),
      resumeOutput: vi.fn(),
      close,
    } as unknown as processes.AgentProcess;
  });
  return { sent, send, exit, launch: () => launch, close };
}

async function open(
  overrides: Partial<AdapterOpenOptions> = {},
  initialization: Initialization = "ready",
) {
  const events: AdapterEvent[] = [];
  const { sent, send, exit, launch, close } = fakeProcess(initialization);
  const adapter = claudeCodeAdapter({ locate: () => ({ command: "test-agent", args: [] }) });
  session = await adapter.open({
    clean: plainText,
    folder: process.cwd(),
    sessionId: "s",
    reference: undefined,
    mode: "auto",
    model: null,
    thinkingLevel: null,
    trusted: false,
    env: {},
    report: (event) => events.push(event),
    log: vi.fn(),
    drop: vi.fn(),
    rawLog: vi.fn(),
    processes: { add() {}, remove() {} },
    ...overrides,
  });
  await session.startTurn("Hello", []);
  const expected = initialization === "pending" ? "control_request" : "user";
  await vi.waitFor(() => expect(sent.some((message) => message.type === expected)).toBe(true));
  return { events, launch: launch(), send, sent, session, exit, close };
}

test("the plan reading prefers precise percentages unless the limit is reached", async () => {
  const { sent } = fakeProcess();
  const limits = await readClaudeLimits({
    clean: plainText,
    program: { command: "test-agent", args: [] },
    env: {},
    processes: { add() {}, remove() {} },
    signal: new AbortController().signal,
  });
  expect(limits.windows.map((window) => window.percentUsed)).toEqual([100, 32.2, 15, 8, 17.6]);
  expect(sent.map((message) => message.request?.subtype)).toEqual(["initialize", "get_usage"]);
});

test.each([
  { rateLimitType: "overage", resetsAt: 1, overageResetsAt: 22 },
  { resetsAt: 44 },
  { rateLimitType: "future" },
])("a rejection outside known plan windows leaves the error alone (%j)", async (info) => {
  const { events, send } = await open();
  send({ type: "rate_limit_event", rate_limit_info: { status: "rejected", ...info } });
  send({ type: "result", subtype: "error_during_execution", errors: ["Try later"] });
  await vi.waitFor(() =>
    expect(events).toContainEqual({ type: "turn-ended", outcome: "failed", error: "Try later" }),
  );
  expect(events.some((event) => event.type === "limits")).toBe(false);
});

test("a retry can give the reset time without making an unrelated failure a limit stop", async () => {
  const { events, send, session } = await open();
  const retry = { type: "system", subtype: "api_retry", usage_limit: { resets_at: 45 } };
  const failed = { type: "result", subtype: "error_during_execution", errors: ["Try later"] };
  send(retry);
  send(failed);
  await vi.waitFor(() => expect(events.some((event) => event.type === "turn-ended")).toBe(true));
  await session.startTurn("Again", []);
  send(retry);
  send({ ...failed, terminal_reason: "five_hour_line_reached" });
  await vi.waitFor(() =>
    expect(events.filter((event) => event.type === "turn-ended")).toEqual([
      { type: "turn-ended", outcome: "failed", error: "Try later" },
      { type: "turn-ended", outcome: "failed", error: "Try later", limit: { resetsAt: 45000 } },
    ]),
  );
});

test("the five-hour limit cannot take a weekly reset time", async () => {
  const { events, send } = await open();
  send({
    type: "system",
    subtype: "api_retry",
    usage_limit: { rate_limit_type: "seven_day", resets_at: 80 },
  });
  send({ type: "result", subtype: "success", terminal_reason: "five_hour_line_reached" });
  await vi.waitFor(() =>
    expect(events.find((event) => event.type === "turn-ended")).toMatchObject({
      outcome: "failed",
      limit: { resetsAt: null },
    }),
  );
});

const missingLine = "No conversation found with session ID: " + sessionId;
const resumeFailure = (error: string) => ({
  type: "result",
  subtype: "error_during_execution",
  is_error: true,
  session_id: sessionId,
  startup_failure_reason: "resume_target_not_found",
  errors: [error],
});

test.each([
  ["ready", "Could not read the conversation folder."],
  ["pending", "Found two copies of the conversation."],
] as const)(
  "an ambiguous resume failure with initialization %s leaves the conversation available",
  async (state, error) => {
    const { events, launch, send, exit } = await open({ reference: sessionId }, state);
    expect(launch.args).toContain("--resume=" + sessionId);
    send(resumeFailure(error));
    exit(1);
    await vi.waitFor(() =>
      expect(events).toEqual([
        { type: "turn-ended", outcome: "failed", error },
        { type: "exited", code: 1, signal: null },
      ]),
    );
  },
);

test.each(["result", "stderr"])(
  "a missing conversation named by both the result and stderr is reported once, %s first",
  async (first) => {
    const { events, launch, send, exit } = await open({ reference: sessionId }, "pending");
    if (first === "stderr") launch.onStderr?.(missingLine);
    send(resumeFailure(missingLine));
    if (first === "result") {
      await vi.waitFor(() => expect(events).toEqual([{ type: "conversation-gone" }]));
      launch.onStderr?.(missingLine);
    }
    exit(1);
    await vi.waitFor(() =>
      expect(events).toEqual([
        { type: "conversation-gone" },
        { type: "exited", code: 1, signal: null },
      ]),
    );
  },
);

test("an older agent reporting a missing conversation on stderr reports it once", async () => {
  const { events, launch, exit } = await open({ reference: sessionId }, "pending");
  launch.onStderr?.("No conversation found with session ID: " + sessionId);
  launch.onStderr?.("No conversation found with session ID: " + sessionId);
  exit(1);
  await vi.waitFor(() =>
    expect(events).toEqual([
      { type: "conversation-gone" },
      { type: "exited", code: 1, signal: null },
    ]),
  );
});

test("a busy conversation remains available for a later resume", async () => {
  const { events, send, exit } = await open({ reference: sessionId }, "pending");
  send({
    type: "result",
    subtype: "error_during_execution",
    startup_failure_reason: "session_held_by_background",
    errors: ["That conversation is busy."],
  });
  exit(1);
  await vi.waitFor(() =>
    expect(events).toEqual([
      { type: "turn-ended", outcome: "failed", error: "That conversation is busy." },
      { type: "exited", code: 1, signal: null },
    ]),
  );
});

test("Stop asks to cancel queued prompts and ends the current one once", async () => {
  const { events, send, sent, session } = await open();
  session.interrupt();
  await vi.waitFor(() =>
    expect(sent.at(-1)?.request).toMatchObject({ subtype: "interrupt", cancel_queued: true }),
  );
  send({ type: "result", subtype: "success", is_error: false, terminal_reason: "aborted_tools" });
  await vi.waitFor(() =>
    expect(events.filter((event) => event.type === "turn-ended")).toEqual([
      { type: "turn-ended", outcome: "interrupted" },
    ]),
  );
});

test("the SDK sends the selected mode, model and effort between turns", async () => {
  const { events, send, sent, session } = await open();
  send({ type: "result", subtype: "success", is_error: false, result: "Done" });
  await vi.waitFor(() => expect(events.some((event) => event.type === "turn-ended")).toBe(true));
  expect(await session.setMode("ask")).toEqual({ outcome: "switched" });
  expect(await session.setModel("small", "high")).toEqual({ outcome: "switched" });
  expect(sent.slice(-3).map((message) => message.request)).toMatchObject([
    { subtype: "set_permission_mode", mode: "default" },
    { subtype: "set_model", model: "small" },
    { subtype: "apply_flag_settings", settings: { effortLevel: "high" } },
  ]);
});

test("a question comes back through the SDK with the chosen answer", async () => {
  const { events, send, sent, session } = await open();
  const question = "Which folder?";
  const questions = [{ question, options: [{ label: "Docs" }, { label: "Tests" }] }];
  send({
    type: "control_request",
    request_id: "ask",
    request: {
      subtype: "can_use_tool",
      tool_name: "AskUserQuestion",
      tool_use_id: "choose",
      input: { questions },
    },
  });
  await vi.waitFor(() =>
    expect(events.at(-1)).toMatchObject({ type: "request", details: { kind: "question" } }),
  );
  session.answer("choose", { kind: "question", answers: [{ chosen: ["Tests"], written: null }] });
  await vi.waitFor(() =>
    expect(sent.at(-1)).toMatchObject({
      type: "control_response",
      response: {
        request_id: "ask",
        response: {
          behavior: "allow",
          updatedInput: { questions, answers: { [question]: "Tests" } },
        },
      },
    }),
  );
});

test("an older CLI can still take the prompt when it omits the server flag", async () => {
  const { events, send } = await open({ tools }, "missing flag");
  send({
    type: "system",
    subtype: "init",
    claude_code_version: "2.1.345",
    permissionMode: "auto",
    mcp_servers: [],
  });
  send({ type: "result", subtype: "success", result: "Done", is_error: false });
  await vi.waitFor(() => expect(events).toContainEqual({ type: "turn-ended", outcome: "done" }));
  expect(events).toContainEqual(
    expect.objectContaining({
      content: { kind: "notice", text: expect.stringContaining("servers not applied") },
    }),
  );
});

const nextId = "00000000-0000-4000-8000-000000000010";
const assistant = (id: string, uuid: string, prompt?: string) => ({
  type: "assistant",
  session_id: id,
  uuid,
  parent_tool_use_id: null,
  user_message_uuid: prompt,
  message: { id: uuid, model: "small", content: [] },
});
const doneIn = (id: string) => ({
  type: "result",
  subtype: "success",
  session_id: id,
  is_error: false,
  result: "",
});
// The order and ids that 2.1.358 writes for `/clear`.
const clearing = (from: string) => [
  {
    type: "conversation_reset",
    trigger: "clear",
    session_id: from,
    uuid: "00000000-0000-4000-8000-0000000000ff",
    new_conversation_id: "00000000-0000-4000-8000-0000000000ff",
  },
  { type: "system", subtype: "background_tasks_changed", session_id: from, tasks: [] },
];
const initOf = (id: string) => ({
  type: "system",
  subtype: "init",
  session_id: id,
  claude_code_version: "2.1.358",
  permissionMode: "auto",
  mcp_servers: [],
});

test.each([sessionId, undefined])(
  "a clear moves to the id of the messages after it once it is recorded (resumed %s)",
  async (reference) => {
    const { events, send, sent, session, launch } = await open({ reference });
    const old =
      reference ??
      launch.args.find((arg) => arg.startsWith("--session-id="))!.slice("--session-id=".length);
    const kept = () =>
      events.filter((event) =>
        ["reference", "point", "turn-accepted", "turn-ended", "item-added"].includes(event.type),
      );
    send(assistant(old, "old"));
    for (const message of clearing(old)) send(message);
    send(assistant(old, "late"));
    send(initOf(nextId));
    send({ type: "system", subtype: "informational", level: "warning", content: "Cleared" });
    send(doneIn(nextId));
    await vi.waitFor(() => expect(kept().at(-1)?.type).toBe("turn-ended"));
    await session.startTurn("After clear", []);
    await vi.waitFor(() =>
      expect(sent.filter((message) => message.type === "user")).toHaveLength(2),
    );
    const { uuid } = sent.findLast((message) => message.type === "user") as { uuid?: string };
    send(initOf(nextId));
    send(assistant(nextId, "fresh", uuid));
    send(assistant(old, "later"));
    send(doneIn(nextId));
    await vi.waitFor(() =>
      expect(kept()).toEqual([
        { type: "reference", reference: old },
        expect.objectContaining({ content: { kind: "notice", text: "Cleared" } }),
        { type: "reference", replaces: old, reference: nextId },
        { type: "turn-ended", outcome: "done" },
        { type: "turn-accepted" },
        { type: "point", point: { after: "fresh" } },
        { type: "turn-ended", outcome: "done" },
      ]),
    );
  },
);

test("a clear before anything was recorded names no conversation to replace", async () => {
  const { events, send, launch } = await open();
  const old = launch.args
    .find((arg) => arg.startsWith("--session-id="))!
    .slice("--session-id=".length);
  for (const message of clearing(old)) send(message);
  send(initOf(nextId));
  send(doneIn(nextId));
  await vi.waitFor(() => expect(events.some((event) => event.type === "turn-ended")).toBe(true));
  expect(events.filter((event) => event.type === "reference")).toEqual([
    { type: "reference", reference: nextId },
  ]);
});

test("the last warning can arrive while the host closes an idle agent", async () => {
  const { events, send, session, close, exit } = await open();
  send({ type: "result", subtype: "success", is_error: false, result: "All done" });
  await vi.waitFor(() => expect(events.some((event) => event.type === "turn-ended")).toBe(true));
  close.mockImplementationOnce(async () => {
    send({
      type: "system",
      subtype: "session_writes_lost",
      error_code: "ENOSPC",
      lost: ["transcript"],
    });
    exit(0);
  });
  await session.close();
  expect(events.filter((event) => event.type === "exited")).toEqual([
    {
      type: "exited",
      code: 0,
      signal: null,
      notice: "Claude Code could not save part of the conversation. The disk was full.",
    },
  ]);
});

test("a save warning after a result reaches the exit without changing the turn", async () => {
  const { events, send, exit } = await open();
  send({ type: "result", subtype: "success", is_error: false, result: "All done" });
  send({
    type: "system",
    subtype: "session_writes_lost",
    error_code: "EDQUOT",
    lost: ["transcript", "global_config"],
    transcript_session_ids: ["private-id"],
  });
  exit(0);
  await vi.waitFor(() => expect(events.at(-1)?.type).toBe("exited"));
  expect(events.filter((event) => event.type !== "context")).toEqual([
    { type: "turn-ended", outcome: "done" },
    {
      type: "exited",
      code: 0,
      signal: null,
      notice:
        "Claude Code could not save part of the conversation. Claude Code could not save changes to its settings. The disk quota was used up.",
    },
  ]);
});

test("a session limited to named tools sends its check for every call", async () => {
  const { sent, launch } = await open({ tools, onlyTools: true });
  expect(launch.args.join(" ")).not.toContain(tools.token);
  expect(sent[0]).toMatchObject({
    request: {
      mcpServers: { whaleshark: { headers: { Authorization: "Bearer " + tools.token } } },
      hooks: { PreToolUse: [{ onFailure: "block" }] },
    },
  });
  expect(sent[0]?.request).not.toMatchObject({ hooks: { PreToolUse: [{ matcher: "Bash" }] } });
});

test.each([
  { matched_ask_rule: { source: "userSettings", tool_name: "show_message" } },
  { auto_mode_unchecked: true },
  { default_to_no: true },
])("the SDK passes on a required human decision for a pre-allowed tool %j", async (reason) => {
  const { events, send, sent, session } = await open({ tools });
  send({
    type: "control_request",
    request_id: "ask",
    request: {
      subtype: "can_use_tool",
      tool_name: "mcp__whaleshark__show_message",
      mcp_server: host,
      tool_use_id: "call",
      input: { text: "Hello" },
      ...reason,
    },
  });
  await vi.waitFor(() => expect(events.at(-1)).toMatchObject({ type: "request", key: "call" }));
  session.answer("call", { kind: "approval", choice: "deny" });
  await vi.waitFor(() =>
    expect(sent.at(-1)).toMatchObject({
      type: "control_response",
      response: { request_id: "ask", response: { behavior: "deny" } },
    }),
  );
});
