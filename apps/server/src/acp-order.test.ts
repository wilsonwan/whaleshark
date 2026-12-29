import { FakeTools } from "./fake-tool-scripts.ts";
import { ToolsEndpoint } from "./tools/endpoint.ts";
import { catalogueOf } from "./tools/find-tools.ts";
import { firstTools } from "./tools/first-tools.ts";
import { systemSessionClock } from "./timeline.ts";
import { plainText } from "./clean-text.ts";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vite-plus/test";
import type { AdapterEvent, AdapterTools } from "./adapter.ts";
import { AcpModes, permissionChoice } from "./acp-modes.ts";
import { acpAdapter, requestMs } from "./acp.ts";
import type { AcpHooks } from "./acp-hooks.ts";
import { agentMode, copilot, copilotPolicy } from "./copilot.ts";
import { grok } from "./grok.ts";
import { antigravity } from "./antigravity.ts";
import { conversationHooks, acpTest } from "./test-acp-hooks.ts";
import { TestClock } from "./test-sessions.ts";
import { acpStandIn, acpVersions } from "./test-setups.ts";
import type { ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { Writable } from "node:stream";
import {
  AgentProcess,
  type AgentWriteCallback,
  type AgentProcessOptions,
} from "./agent-process.ts";

const fake = vi.hoisted(() => ({
  spawn: (_options: AgentProcessOptions): unknown => undefined,
}));

vi.mock("./agent-process.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./agent-process.ts")>()),
  spawnAgentProcess: (options: AgentProcessOptions) => fake.spawn(options),
}));

const folders: string[] = [];

const settle = <T>(check: () => T | Promise<T>) =>
  vi.waitFor(check, { interval: 1, timeout: 5000 });

afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

function failingProcess(options: AgentProcessOptions) {
  return {
    pid: 1,
    started: Promise.resolve(),
    write(text: string, written: AgentWriteCallback) {
      written("written");
      const message = JSON.parse(text) as { id: number; method: string };
      if (message.method !== "initialize") return;
      setImmediate(() => {
        options.onOutput(
          `${JSON.stringify({ jsonrpc: "2.0", id: message.id, error: { code: -32603, message: "The agent cannot start" } })}\n`,
        );
        options.onExit({ code: 1, signal: null });
      });
    },
    pauseOutput: () => {},
    resumeOutput: () => {},
    close: () => Promise.resolve(),
  };
}

const line = (message: object) => `${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`;

const chunk = (text: string) =>
  line({
    method: "session/update",
    params: {
      sessionId: "a1",
      update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } },
    },
  });

const requests = Array.from({ length: 20 }, (_, sent) =>
  line({ id: `r${sent}`, method: "fs/read_text_file", params: {} }),
);

function lateWritingProcess(options: AgentProcessOptions, between: (id: number) => string) {
  let turns = 0;
  let wroteLate = false;
  const answers: Record<string, () => unknown> = {
    initialize: () => ({
      protocolVersion: 1,
      agentCapabilities: { sessionCapabilities: { resume: {} } },
    }),
    "session/new": () => ({
      sessionId: "a1",
      modes: {
        currentModeId: "default",
        availableModes: [{ id: "default", name: "Default" }],
      },
    }),
  };
  return {
    pid: 1,
    started: Promise.resolve(),
    write(text: string, written: AgentWriteCallback) {
      written("written");
      const { id, method = "" } = JSON.parse(text) as { id?: number; method?: string };
      if (typeof id !== "number" || method === "") return;
      setImmediate(() => {
        const answer = answers[method];
        if (answer) options.onOutput(line({ id, result: answer() }));
        else if (method !== "session/prompt") {
          wroteLate = true;
          options.onOutput(between(id));
        } else {
          if (turns === 1 && !wroteLate) options.onOutput(chunk("late"));
          options.onOutput(
            `${chunk(`reply ${++turns}`)}${line({ id, result: { stopReason: "end_turn" } })}`,
          );
        }
      });
    },
    pauseOutput: () => {},
    resumeOutput: () => {},
    close: () => Promise.resolve(),
  };
}

function answeringProcess(options: AgentProcessOptions) {
  const answers: Record<string, unknown> = {
    initialize: { protocolVersion: 1, agentCapabilities: { sessionCapabilities: { resume: {} } } },
    "session/new": {
      sessionId: "a1",
      modes: {
        currentModeId: "default",
        availableModes: [{ id: "default", name: "Default" }],
      },
    },
  };
  return {
    pid: 1,
    started: Promise.resolve(),
    write(text: string, written: AgentWriteCallback) {
      written("written");
      const message = JSON.parse(text) as { id?: number; method?: string };
      if (message.method === undefined || message.id === undefined) return;
      setImmediate(() => {
        if (message.method !== "session/prompt") {
          options.onOutput(line({ id: message.id, result: answers[message.method as string] }));
          return;
        }
        for (const request of requests) options.onOutput(request);
        options.onOutput(line({ id: message.id, result: { stopReason: "end_turn" } }));
        options.onExit({ code: 0, signal: null });
      });
    },
    pauseOutput: () => {},
    resumeOutput: () => {},
    close: () => Promise.resolve(),
  };
}

async function openWith(
  hooks: AcpHooks,
  spawn: typeof fake.spawn,
  clock: TestClock = new TestClock(),
  reference?: string,
  tools?: AdapterTools,
) {
  fake.spawn = spawn;
  const folder = mkdtempSync(join(tmpdir(), "ws-acp-order-"));
  folders.push(folder);
  const events: AdapterEvent[] = [];
  const logs: string[] = [];
  const adapter = acpAdapter(
    { ...hooks, readVersion: async () => [99, 0, 0] },
    {
      locate: () => acpStandIn(),
      clock,
      versions: acpVersions,
    },
  );
  const session = await adapter.open({
    clean: plainText,
    sessionId: "order",
    tools,
    folder,
    mode: hooks.permissionOption ? "ask" : "full-access",
    model: null,
    thinkingLevel: null,
    trusted: true,
    reference,
    report: (event) => events.push(event),
    drop: () => {},
    rawLog: () => {},
    log: (line) => logs.push(line),
    env: { PATH: process.env.PATH ?? "", HOME: folder },
    processes: { add: () => {}, remove: () => {} },
  });
  return { session, events, logs };
}

describe("when the agent answers the prompt and ends at once", () => {
  const hooks = acpTest;
  test("the turn ends as done before the exit is reported, however much is queued before the answer", async () => {
    const { session, events } = await openWith(hooks, answeringProcess);
    await session.startTurn("hello", []);
    await settle(() => expect(events.at(-1)?.type).toBe("exited"));
    expect(events.slice(-2)).toEqual([
      { type: "turn-ended", outcome: "done" },
      { type: "exited", code: 0, signal: null },
    ]);
    await session.close();
  });
});

describe("when the agent writes more of a turn after the turn's end", () => {
  const hooks = acpTest;
  const refused = (id: number) => line({ id, error: { code: -32601, message: "Unknown method" } });

  test.each<[string, (id: number, clock: TestClock) => string]>([
    ["before it answers what it is asked next", (id) => `${chunk("late")}${refused(id)}`],
    ["right behind that answer", (id) => `${refused(id)}${chunk("late")}`],
    [
      "behind requests that are still read when that answer is given up",
      (_id, clock) => {
        queueMicrotask(() => clock.advance(1_000));
        return `${requests.join("")}${chunk("late")}`;
      },
    ],
  ])("what it writes %s is not in the next turn", async (_when, between) => {
    const clock = new TestClock();
    const { session, events } = await openWith(
      hooks,
      (options) => lateWritingProcess(options, (id) => between(id, clock)),
      clock,
    );
    const ends = () => events.filter((event) => event.type === "turn-ended");
    await session.startTurn("one", []);
    await settle(() => expect(ends()).toHaveLength(1));
    await session.startTurn("two", []);
    await settle(() => expect(ends()).toHaveLength(2));
    const texts = events.flatMap((event) =>
      event.type === "item-added" ? [event.content.text] : [],
    );
    expect(texts).toEqual(["reply 1", "reply 2"]);
    expect(JSON.stringify(events)).not.toContain("late");
    await session.close();
  });
});

describe("when the agent ends while the open is failing", () => {
  const hooks = acpTest;
  test("the turn fails with the agent's text before the exit is reported", async () => {
    const { session, events } = await openWith(hooks, failingProcess);
    const outcome = await Promise.resolve(session.startTurn("hello", [])).then(
      () => undefined,
      (error: unknown) => ({
        text: (error as Error).message,
        exitsBefore: events.filter((event) => event.type === "exited").length,
      }),
    );
    expect(outcome).toEqual({ text: "The agent cannot start", exitsBefore: 0 });
    await settle(() =>
      expect(events.filter((event) => event.type === "exited")).toEqual([
        { type: "exited", code: 1, signal: null },
      ]),
    );
    await session.close();
  });
});

const availableModes = ["default", "accept-edits", "auto", "plan"].map((id) => ({ id, name: id }));
const config = (value: string) => ({
  configOptions: [
    {
      id: "policy",
      type: "select",
      category: "mode",
      currentValue: value,
      options: availableModes.map(({ id }) => ({ value: id, name: id })),
    },
  ],
});
const modeState = (currentModeId: string) => ({ modes: { availableModes, currentModeId } });
const changed = (currentModeId: string, sessionId = "a1") =>
  line({
    method: "session/update",
    params: { sessionId, update: { sessionUpdate: "current_mode_update", currentModeId } },
  });
const grant = (id: string, params: object = {}) =>
  line({
    id,
    method: "session/request_permission",
    params: {
      sessionId: "a1",
      toolCall: { toolCallId: "tool", kind: "execute", title: "ls", rawInput: { command: "ls" } },
      options: [
        { kind: "allow_once", name: "Allow", optionId: "yes" },
        { kind: "reject_once", name: "Deny", optionId: "no" },
      ],
      ...params,
    },
  });
const question = (id: number | string, scope: object) =>
  line({
    id,
    method: "elicitation/create",
    params: {
      mode: "form",
      message: "Choose",
      requestedSchema: { properties: { note: { type: "string" } } },
      ...scope,
    },
  });
const response = (id: number, result: object) => line({ id, result });
const refused = (id: number) =>
  line({ id, error: { code: -32602, message: "Refused " + "x".repeat(1200) } });
type Message = { method: string; id: number; params: Record<string, unknown>; result?: unknown };

const switchHooks: AcpHooks = {
  ...acpTest,
  modes: { ask: "default", auto: "auto", "full-access": "app" },
  fullAccessBase: "accept-edits",
  modeAllowed: antigravity.modeAllowed,
};

async function peer(
  initial: object,
  reply: (message: Message) => string,
  method = "session/new",
  hooks = switchHooks,
  initializeMeta?: object,
  promptWrite?: (written: AgentWriteCallback, options: AgentProcessOptions, text: string) => void,
) {
  const sent: Message[] = [];
  let send: (lines: string) => void = () => {};
  const clock = new TestClock();
  const { events, session, logs } = await openWith(
    hooks,
    (options) => {
      send = options.onOutput;
      return {
        ...answeringProcess(options),
        write(text: string, written: AgentWriteCallback) {
          const msg = JSON.parse(text) as Message;
          if (msg.method === "session/prompt" && promptWrite) promptWrite(written, options, text);
          else written("written");
          sent.push(msg);
          const { id } = msg;
          setImmediate(() => {
            if (msg.method === "initialize")
              send(
                response(id, {
                  _meta: initializeMeta,
                  protocolVersion: 1,
                  agentCapabilities: {
                    loadSession: true,
                    sessionCapabilities: method === "session/load" ? {} : { resume: {} },
                  },
                }),
              );
            else if (msg.method === method)
              send(reply(msg) + response(id, { sessionId: "a1", ...initial }));
            else send(reply(msg));
          });
        },
      };
    },
    clock,
    method === "session/new" ? undefined : "a1",
  );
  const count = (method: string) => sent.filter((msg) => msg.method === method).length;
  return { sent, events, session, clock, count, logs, send: (lines: string) => send(lines) };
}

describe("mode verification", () => {
  test.each([
    ["missing base", modeState("default"), { ...antigravity, fullAccessBase: "missing" }],
    ["contradiction", { ...config("default"), ...modeState("accept-edits") }, antigravity],
    ["plan without a base", modeState("plan"), acpTest],
    ["wrong config response", config("default"), switchHooks],
  ] as const)("%s prevents input and grants", async (_, initial, hooks) => {
    const run = await peer(
      initial,
      (msg) =>
        msg.method === "session/set_config_option"
          ? grant("early") + response(msg.id, config("default"))
          : "",
      "session/new",
      hooks,
    );
    await expect(run.session.startTurn("never", [])).rejects.toThrow();
    expect(run.events).toContainEqual(
      expect.objectContaining({ type: "mode-refused", mode: "full-access" }),
    );
    expect(run.count("session/prompt")).toBe(0);
    expect(JSON.stringify(run.sent)).not.toContain('"selected"');
    await run.session.close();
  });
});

test.each(["before", "after"])(
  "requires a matching mode update %s the empty reply",
  async (when) => {
    const run = await peer(modeState("default"), ({ method, id }) => {
      if (method !== "session/set_mode") return "";
      const update = changed("accept-edits");
      return when === "before" ? update + response(id, {}) : response(id, {}) + update;
    });
    await run.session.startTurn("go", []);
    await settle(() => expect(run.count("session/prompt")).toBe(1));
    await run.session.close();
  },
);

test("neither a replayed nor a foreign update verifies an empty mode reply", async () => {
  const run = await peer(
    modeState("default"),
    ({ method, id }) => {
      if (method === "session/load")
        return changed("accept-edits") + grant("replay") + question("past", { sessionId: "a1" });
      return method === "session/set_mode"
        ? response(id, {}) + changed("accept-edits", "other") + grant("early")
        : "";
    },
    "session/load",
  );
  const start = Promise.resolve(run.session.startTurn("never", []));
  await settle(() => expect(run.sent.filter((m) => m.result)).toHaveLength(3));
  run.clock.advance(30000);
  await expect(start).rejects.toThrow();
  expect(run.count("session/prompt")).toBe(0);
  expect(run.events.some((e) => e.type === "request" || e.type === "mode-refused")).toBe(false);
  expect(JSON.stringify(run.sent)).not.toContain('"selected"');
  await run.session.close();
});

test("a contradictory update next to a good reply fails the open", async () => {
  const run = await peer(config("default"), ({ method, id }) =>
    method === "session/set_config_option"
      ? response(id, config("accept-edits")) + changed("plan")
      : "",
  );
  await expect(run.session.startTurn("never", [])).rejects.toThrow();
  expect(run.count("session/prompt")).toBe(0);
  await run.session.close();
});

test("a refused switch preserves the previous mode and bounds the explanation", async () => {
  const run = await peer(config("accept-edits"), ({ method, id }) =>
    method === "session/set_config_option" ? refused(id) : "",
  );
  await run.session.startTurn("work", []);
  expect(await run.session.setMode("ask")).toEqual({
    outcome: "refused",
    text: expect.stringMatching(/^Refused .{1016}$/u),
  });
  run.send(grant("live"));
  await settle(() =>
    expect(run.sent).toContainEqual(
      expect.objectContaining({
        id: "live",
        result: { outcome: { outcome: "selected", optionId: "yes" } },
      }),
    ),
  );
  await run.session.close();
});

test("an unconfirmed switch cannot grant a request, and failed restoration ends the turn", async () => {
  const run = await peer(config("accept-edits"), ({ method, id, params }) => {
    if (method !== "session/set_config_option") return "";
    return params.value === "auto"
      ? grant("unverified") + response(id, config("plan"))
      : refused(id);
  });
  await run.session.startTurn("work", []);
  expect(await run.session.setMode("auto")).toMatchObject({ outcome: "refused" });
  expect(run.count("session/set_config_option")).toBe(2);
  expect(JSON.stringify(run.sent)).not.toContain('"selected"');
  expect(run.events).toContainEqual(
    expect.objectContaining({ type: "turn-ended", outcome: "failed" }),
  );
  await run.session.close();
});

test("unsolicited changes during a turn restore immediately or cancel and close on refusal", async () => {
  const run = await peer(config("accept-edits"), ({ method, id }) =>
    method === "session/set_config_option" ? refused(id) : "",
  );
  await run.session.startTurn("work", []);
  run.send(changed("plan") + grant("unsafe"));
  await settle(() => expect(run.events.at(-1)?.type).toBe("exited"));
  expect(run.events).toContainEqual(
    expect.objectContaining({ type: "mode-refused", mode: "full-access" }),
  );
  expect(run.events).toContainEqual(
    expect.objectContaining({ type: "turn-ended", outcome: "failed" }),
  );
  expect(JSON.stringify(run.sent)).not.toContain('"selected"');
  expect(run.count("session/cancel")).toBe(1);
});

test("a switch during the gap wins over the previous mode and a late gap answer", async () => {
  const run = await peer(config("accept-edits"), ({ method, id, params }) => {
    if (method === "session/prompt") return response(id, { stopReason: "end_turn" });
    if (method === "session/set_config_option") return response(id, config(String(params.value)));
    return "";
  });
  await run.session.startTurn("first", []);
  await settle(() => expect(run.events.at(-1)?.type).toBe("turn-ended"));
  run.send(changed("plan"));
  await settle(() => expect(run.count("session/set_config_option")).toBe(1));
  const next = run.session.startTurn("second", []);
  await settle(() => expect(run.count("_whaleshark/turn")).toBe(1));
  expect(await run.session.setMode("ask")).toEqual({ outcome: "switched" });
  run.clock.advance(1000);
  await next;
  const gap = run.sent.find((m) => m.method === "_whaleshark/turn")!;
  run.send(response(gap.id, config("accept-edits")));
  await settle(() => expect(run.count("session/prompt")).toBe(2));
  expect(
    run.sent.filter((m) => m.method === "session/set_config_option").map((m) => m.params.value),
  ).toEqual(["accept-edits", "default"]);
  await run.session.close();
});

test("opening and prompt forms require live typed scope and do not block the reader", async () => {
  const run = await peer(config("accept-edits"), ({ method, id }) => {
    if (method === "session/new")
      return (
        question("open", { requestId: id }) +
        question("wrong", { requestId: String(id) }) +
        grant("premature")
      );
    if (method === "session/prompt")
      return (
        question(7, { requestId: id }) +
        question(7, { sessionId: "a1" }) +
        question("7", { sessionId: "a1", toolCallId: "tool" }) +
        question("foreign", { sessionId: "other" }) +
        grant("other", { sessionId: "elsewhere", _meta: { requestId: id } }) +
        question("long", { sessionId: "a1", toolCallId: "x".repeat(257) }) +
        chunk("progress")
      );
    return "";
  });
  await run.session.startTurn("go", []);
  await settle(() => expect(run.events.some((e) => e.type === "item-added")).toBe(true));
  const requests = run.events.filter((e) => e.type === "request");
  expect(requests).toHaveLength(3);
  expect(new Set(requests.map((e) => e.key)).size).toBe(3);
  run.send(line({ method: "$/cancel_request", params: { requestId: 7 } }));
  await settle(() =>
    expect(run.events.filter((e) => e.type === "request-withdrawn")).toEqual([
      { type: "request-withdrawn", key: requests[1]!.key },
    ]),
  );
  for (const { key } of requests) run.session.answer(key, { kind: "question", answers: null });
  await settle(() => expect(run.sent.filter((m) => m.result)).toHaveLength(8));
  expect(run.sent.filter((m) => m.result).map((m) => [m.id, m.result])).toEqual(
    expect.arrayContaining([
      [7, { action: "cancel" }],
      ["7", { action: "decline" }],
      ["wrong", { action: "cancel" }],
      ["open", { action: "decline" }],
      ["foreign", { action: "cancel" }],
      ["long", { action: "cancel" }],
    ]),
  );
  expect(JSON.stringify(run.sent)).not.toContain('"selected"');
  await run.session.close();
});

test("a decision during a switch waits for verification before granting the tool", async () => {
  const run = await peer(config("default"), () => "");
  await run.session.setMode("ask");
  await run.session.startTurn("go", []);
  run.send(grant("decision"));
  await settle(() => expect(run.events.at(-1)?.type).toBe("request"));
  const decision = run.events.find((e) => e.type === "request")!;
  const switching = run.session.setMode("auto");
  run.session.answer(decision.key, { kind: "approval", choice: "0" });
  await settle(() => expect(run.count("session/set_config_option")).toBe(1));
  expect(run.sent.filter((m) => m.result)).toHaveLength(0);
  const switchId = run.sent.find((m) => m.method === "session/set_config_option")!.id;
  run.send(response(switchId, config("auto")));
  expect(await switching).toEqual({ outcome: "switched" });
  await settle(() =>
    expect(run.sent).toContainEqual(
      expect.objectContaining({
        id: "decision",
        result: { outcome: { outcome: "selected", optionId: "yes" } },
      }),
    ),
  );
  await run.session.close();
});

test("an unreadable switch response fails without narrowing and restores before further input", async () => {
  const run = await peer(config("accept-edits"), ({ method, id, params }) =>
    method === "session/set_config_option"
      ? response(id, params.value === "auto" ? {} : config("accept-edits"))
      : "",
  );
  await run.session.startTurn("go", []);
  expect(await run.session.setMode("auto")).toMatchObject({ outcome: "failed" });
  expect(run.count("session/set_config_option")).toBe(2);
  expect(run.events.some((e) => e.type === "mode-refused")).toBe(false);
  await run.session.close();
});

test("agent-enforced full access still sends a permission to the person", async () => {
  const run = await peer(modeState("default"), () => "", "session/new", {
    ...acpTest,
    modes: { "full-access": "default" },
  });
  await run.session.startTurn("go", []);
  run.send(grant("decision") + question("form", { sessionId: "a1" }));
  await settle(() => expect(run.events.filter((e) => e.type === "request")).toHaveLength(2));
  await run.session.close();
  expect(run.sent.filter((m) => m.result).map((m) => m.result)).toEqual([
    { outcome: { outcome: "cancelled" } },
    { action: "cancel" },
  ]);
});

test.each([
  ["full-access", "default", "enableTerminalSandbox", true],
  ["accept-edits", "default", "toolPermission", "proceed-in-sandbox"],
  ["auto", "auto", "toolPermission", "strict"],
] as const)(
  "a reported policy incompatible with %s blocks launch",
  async (mode, target, id, currentValue) => {
    const run = await peer(
      { configOptions: [...config(target).configOptions, { id, currentValue }] },
      () => "",
      "session/new",
      antigravity,
    );
    expect(await run.session.setMode(mode)).toEqual({ outcome: "switched" });
    await expect(run.session.startTurn("never", [])).rejects.toThrow();
    expect(run.events).toContainEqual(expect.objectContaining({ type: "mode-refused", mode }));
    expect(run.count("session/prompt")).toBe(0);
    await run.session.close();
  },
);

test("leaving auto needs an unsandboxed reply even when the mode id matches", async () => {
  const run = await peer(config("auto"), ({ method, id, params }) => {
    if (method !== "session/set_config_option") return "";
    return response(id, {
      configOptions: [
        ...config(String(params.value)).configOptions,
        { id: "enableTerminalSandbox", currentValue: true },
      ],
    });
  });
  await run.session.setMode("auto");
  await run.session.startTurn("work", []);
  expect(await run.session.setMode("full-access")).toMatchObject({ outcome: "refused" });
  expect(
    run.sent.filter((m) => m.method === "session/set_config_option").map((m) => m.params.value),
  ).toEqual(["accept-edits", "auto"]);
  await run.session.close();
});

test.each([-32002])(
  "an unrelated RPC failure %i is not a refusal of the requested mode",
  async (code) => {
    const run = await peer(config("accept-edits"), ({ method, id, params }) => {
      if (method !== "session/set_config_option") return "";
      return params.value === "default"
        ? line({ id, error: { code, message: "Unrelated" } })
        : response(id, config("accept-edits"));
    });
    await run.session.startTurn("work", []);
    expect(await run.session.setMode("ask")).toMatchObject({ outcome: "failed" });
    expect(run.events.some((e) => e.type === "mode-refused")).toBe(false);
    await run.session.close();
  },
);

test("refusing a switch after the policy changed requires verifying the old mode again", async () => {
  const run = await peer(config("accept-edits"), ({ method, id, params }) => {
    if (method !== "session/set_config_option") return "";
    const policy = { id: "enableTerminalSandbox", currentValue: true };
    return params.value === "default"
      ? line({
          method: "session/update",
          params: {
            sessionId: "a1",
            update: { sessionUpdate: "config_option_update", configOptions: [policy] },
          },
        }) + refused(id)
      : grant("unsafe") +
          response(id, { configOptions: [...config("accept-edits").configOptions, policy] });
  });
  await run.session.startTurn("work", []);
  expect(await run.session.setMode("ask")).toMatchObject({ outcome: "refused" });
  expect(
    run.sent.filter((m) => m.method === "session/set_config_option").map((m) => m.params.value),
  ).toEqual(["default", "accept-edits"]);
  expect(run.sent.some((m) => JSON.stringify(m.result)?.includes("selected"))).toBe(false);
  expect(run.events).toContainEqual(
    expect.objectContaining({ type: "turn-ended", outcome: "failed" }),
  );
  await run.session.close();
});

test("the agent's opening error is limited to 2,000 characters", async () => {
  const run = await peer(config("default"), ({ method, id }) =>
    method === "session/new"
      ? line({ id, error: { code: -32602, message: "a".repeat(2001) } })
      : "",
  );
  await expect(run.session.startTurn("never", [])).rejects.toMatchObject({
    message: "a".repeat(1999) + "…",
  });
  expect(run.count("session/prompt")).toBe(0);
  await run.session.close();
});

test("only a person can answer forms at open, on the prompt, in the session or from a verified child", async () => {
  const run = await peer(config("default"), ({ method, id }) => {
    if (method === "session/new") return question("opening", { requestId: id });
    if (method !== "session/prompt") return "";
    return (
      question("prompt", { requestId: id }) +
      question("session", { sessionId: "a1" }) +
      line({
        method: "session/update",
        params: {
          sessionId: "a1",
          update: { sessionUpdate: "subagent_update", sessionId: "child" },
        },
      }) +
      question("child", { sessionId: "child" }) +
      grant("approval")
    );
  });
  await run.session.setMode("ask");
  await run.session.startTurn("ask", []);
  await settle(() => expect(run.events.filter((e) => e.type === "request")).toHaveLength(5));
  const requests = run.events.filter((e) => e.type === "request");
  expect(requests.slice(0, 4)).toMatchObject(
    Array(4).fill({ personOnly: true, details: { kind: "question" } }),
  );
  expect(requests[4]).toMatchObject({ details: { kind: "approval" } });
  expect(requests[4]).not.toHaveProperty("personOnly");
  await run.session.close();
});

const policy = (sandbox = "off") =>
  ["sandbox", "allow_all"].map((id) => ({
    id,
    name: id,
    type: "select",
    currentValue: id === "sandbox" ? sandbox : "off",
    options: ["off", "on"].map((value) => ({ value, name: value })),
  }));
const ordinary = (currentValue = agentMode, name = "Agent", sandbox = "off") => ({
  configOptions: [
    {
      id: "mode",
      category: "mode",
      type: "select",
      currentValue,
      options: [
        { value: agentMode, name },
        { value: "plan", name: "Plan" },
      ],
    },
    ...policy(sandbox),
  ],
});
const legacy = (currentModeId: string, name = "Agent", sandbox = "off") => ({
  modes: {
    currentModeId,
    availableModes: [
      { id: agentMode, name },
      { id: "plan", name: "Plan" },
    ],
  },
  configOptions: policy(sandbox),
});
const policyChange = (state: object, sessionId = "a1") =>
  line({
    method: "session/update",
    params: { sessionId, update: { sessionUpdate: "config_option_update", ...state } },
  });

const sandboxHooks: AcpHooks = {
  ...acpTest,
  modes: { ask: agentMode, auto: "assisted", "full-access": "app" },
  fullAccessBase: agentMode,
  modeAllowed: (mode, options) =>
    mode !== "full-access" ||
    options.some(
      (o) =>
        typeof o === "object" &&
        o !== null &&
        "id" in o &&
        o.id === "sandbox" &&
        "currentValue" in o &&
        o.currentValue === "off",
    ),
};

test.each([
  agentMode.replace("#agent", "#autopilot"),
  agentMode.toUpperCase(),
  agentMode.split("#")[0],
])("Copilot refuses a substitute for Agent: %s", async (id) => {
  const run = await peer(
    {
      modes: { currentModeId: id, availableModes: [{ id, name: "Agent" }] },
      configOptions: policy(),
    },
    () => "",
    "session/new",
    copilot,
  );
  await expect(run.session.startTurn("never", [])).rejects.toThrow();
  expect(run.count("session/set_mode")).toBe(0);
  expect(run.count("session/prompt")).toBe(0);
  await run.session.close();
});

function copilotSettings(value: string) {
  const plan = agentMode.replace("#agent", "#plan");
  const availableModes = [
    { id: agentMode, name: "Agent" },
    { id: plan, name: "Plan" },
    { id: agentMode.replace("#agent", "#autopilot"), name: "Autopilot" },
  ];
  const permission = {
    id: "allow_all",
    category: "permissions",
    type: value === "not-select" ? "boolean" : "select",
    currentValue: ["duplicate", "not-select"].includes(value) ? "off" : value,
    options: ["off", "auto", "on"].map((value) => ({ value, name: value })),
  };
  return {
    modes: { currentModeId: agentMode, availableModes },
    configOptions: [
      {
        id: "mode",
        category: "mode",
        type: "select",
        currentValue: agentMode,
        options: availableModes.map(({ id, name }) => ({ value: id, name })),
      },
      ...["model", "reasoning_effort"].map((id) => ({
        id,
        type: "select",
        currentValue: "one",
        options: [{ value: "one", name: "One" }],
      })),
      ...(value === "missing"
        ? []
        : value === "duplicate"
          ? [permission, permission]
          : [permission]),
    ],
  };
}

describe.each([
  ["ask", "off", "full-access", "on"],
  ["full-access", "on", "auto", "auto"],
] as const)("Copilot switching from %s (%s) to %s (%s)", (from, previous, to, target) => {
  test.each([target, "missing"])(
    "waits for the late %s switch reply before restoring permissions",
    async (value) => {
      const run = await peer(copilotSettings(previous), () => "", "session/new", copilot);
      const changes = () =>
        run.sent.filter(
          (m) => m.method === "session/set_config_option" || m.method === "session/set_mode",
        );
      expect(await run.session.setMode(from)).toEqual({ outcome: "switched" });
      await run.session.startTurn("work", []);
      run.send(
        grant(
          "pending",
          from === "full-access"
            ? { toolCall: { toolCallId: "trust", kind: "other", title: "Trust this folder?" } }
            : {},
        ),
      );
      await settle(() => expect(run.events.some((e) => e.type === "request")).toBe(true));
      const pending = run.events.find((e) => e.type === "request")!;
      const switching = run.session.setMode(to);
      await settle(() => expect(changes()).toHaveLength(1));
      run.send(changed(agentMode.replace("#agent", "#plan")) + chunk("after plan"));
      await settle(() => expect(JSON.stringify(run.events)).toContain("after plan"));
      run.session.answer(pending.key, { kind: "approval", choice: "0" });
      await new Promise((resolve) => setImmediate(resolve));
      expect(changes().map((m) => m.params.value)).toEqual([target]);
      expect(JSON.stringify(run.events)).toContain("restoring the session");
      run.send(response(changes()[0]!.id, copilotSettings(value)));
      if (["auto", "on", "off"].includes(value)) {
        await settle(() => expect(changes()).toHaveLength(2));
        expect(changes()[1]!.params).toMatchObject({ configId: "allow_all", value: previous });
        expect(JSON.stringify(run.sent)).not.toContain('"selected"');
        run.send(response(changes()[1]!.id, copilotSettings(previous)));
        await settle(() => expect(JSON.stringify(run.sent)).toContain('"selected"'));
      } else {
        await settle(() =>
          expect(run.events).toContainEqual(
            expect.objectContaining({ type: "turn-ended", outcome: "failed" }),
          ),
        );
        expect(JSON.stringify(run.sent)).not.toContain('"selected"');
      }
      expect(await switching).toMatchObject({ outcome: "refused" });
      expect(run.count("session/prompt")).toBe(1);
      await run.session.close();
    },
  );
});
test.each([["ask", "off"]] as const)(
  "Copilot waits for %s confirmation before sending another prompt after full access",
  async (mode, value) => {
    const run = await peer(
      copilotSettings("on"),
      ({ method, id }) =>
        method === "session/prompt" ? response(id, { stopReason: "end_turn" }) : "",
      "session/new",
      copilot,
    );
    await run.session.setMode("full-access");
    await run.session.startTurn("first", []);
    await settle(() => expect(run.events.at(-1)?.type).toBe("turn-ended"));
    const switchMode = run.session.setMode(mode);
    const next = run.session.startTurn("next", []);
    await settle(() => expect(run.count("_whaleshark/turn")).toBe(1));
    run.clock.advance(1000);
    const change = run.sent.find((m) => m.method === "session/set_config_option")!;
    expect(change.params).toMatchObject({ configId: "allow_all", value });
    await new Promise((resolve) => setImmediate(resolve));
    expect(run.count("session/prompt")).toBe(1);
    run.send(response(change.id, copilotSettings(value)));
    expect(await switchMode).toEqual({ outcome: "switched" });
    await next;
    await settle(() => expect(run.count("session/prompt")).toBe(2));
    await run.session.close();
  },
);

test.each([
  ["ask", "off", "0", "yes"],
  ["auto", "auto", "1", "no"],
] as const)(
  "Copilot waits for %s before answering a permission received while leaving full access",
  async (mode, value, choice, optionId) => {
    const run = await peer(copilotSettings("on"), () => "", "session/new", copilot);
    await run.session.setMode("full-access");
    await run.session.startTurn("work", []);
    const switching = run.session.setMode(mode);
    await settle(() => expect(run.count("session/set_config_option")).toBe(1));
    run.send(grant("during"));
    await settle(() => expect(run.events.at(-1)?.type).toBe("request"));
    const pending = run.events.find((event) => event.type === "request")!;
    run.session.answer(pending.key, { kind: "approval", choice });
    await new Promise((resolve) => setImmediate(resolve));
    expect(run.sent.filter((m) => m.result)).toEqual([]);
    const change = run.sent.find((m) => m.method === "session/set_config_option")!;
    run.send(response(change.id, copilotSettings(value)));
    expect(await switching).toEqual({ outcome: "switched" });
    await settle(() =>
      expect(run.sent).toContainEqual(
        expect.objectContaining({
          id: "during",
          result: { outcome: { outcome: "selected", optionId } },
        }),
      ),
    );
    await run.session.close();
  },
);

test("Copilot holds the next prompt until ask is restored after a late switch reply", async () => {
  const run = await peer(
    copilotSettings("off"),
    ({ method, id }) =>
      method === "session/prompt" ? response(id, { stopReason: "end_turn" }) : "",
    "session/new",
    copilot,
  );
  await run.session.startTurn("first", []);
  await settle(() => expect(run.events.at(-1)?.type).toBe("turn-ended"));
  const switching = run.session.setMode("auto");
  const changes = () => run.sent.filter((m) => m.method === "session/set_config_option");
  await settle(() => expect(changes()).toHaveLength(1));
  run.send(changed(agentMode.replace("#agent", "#plan")));
  const next = run.session.startTurn("second", []);
  await settle(() => expect(run.count("_whaleshark/turn")).toBe(1));
  run.clock.advance(1000);
  run.send(response(changes()[0]!.id, copilotSettings("on")));
  await settle(() => expect(changes()).toHaveLength(2));
  expect(changes()[1]!.params).toMatchObject({ configId: "allow_all", value: "off" });
  expect(run.count("session/prompt")).toBe(1);
  run.send(response(changes()[1]!.id, copilotSettings("off")));
  expect(await switching).toMatchObject({ outcome: "refused" });
  await next;
  await settle(() => expect(run.count("session/prompt")).toBe(2));
  await run.session.close();
});

test("Copilot accepts a legacy mode confirmed after an empty reply", async () => {
  const run = await peer(
    legacy("plan"),
    ({ method, id }) =>
      method === "session/set_mode" ? response(id, {}) + policyChange(ordinary()) : "",
    "session/new",
    copilot,
  );
  await run.session.startTurn("work", []);
  await settle(() => expect(run.count("session/prompt")).toBe(1));
  await run.session.close();
});

const selections = (run: Awaited<ReturnType<typeof peer>>) =>
  run.sent.filter((m) => m.method === "session/set_config_option");

test("Copilot holds opening trust during selection", async () => {
  for (const choice of ["0", "1"]) {
    const run = await peer(copilotSettings("on"), () => "", "session/new", copilot);
    const opening = run.session.startTurn("work", []);
    await settle(() => expect(selections(run)).toHaveLength(1));
    run.send(
      grant("trust", {
        ...(choice === "1" && { requestId: selections(run)[0]!.id }),
        toolCall: { toolCallId: "trust", kind: "other", title: "Trust this folder?" },
      }),
    );
    await settle(() => expect(run.events.some((e) => e.type === "request")).toBe(true));
    run.session.answer(run.events.find((e) => e.type === "request")!.key, {
      kind: "approval",
      choice,
    });
    await new Promise((resolve) => setImmediate(resolve));
    expect(run.sent.filter((m) => m.result)).toEqual([]);
    run.send(response(selections(run)[0]!.id, {}) + policyChange(copilotSettings("on")));
    await new Promise((resolve) => setImmediate(resolve));
    expect(run.sent.filter((m) => m.result)).toEqual([]);
    run.send(policyChange(copilotSettings("off")));
    await opening;
    await settle(() =>
      expect(run.sent.filter((m) => m.result).map((m) => m.result)).toEqual([
        { outcome: { outcome: "selected", optionId: choice === "0" ? "yes" : "no" } },
      ]),
    );
    await run.session.close();
  }
});

test("permission selectors require one select even without a policy hook", () => {
  const hooks = { ...copilot, modeAllowed: undefined };
  for (const bad of ["duplicate", "not-select"])
    expect(permissionChoice(hooks, "ask", copilotSettings(bad))).toBeUndefined();
});

test("an opening hook requires explicit confirmation even when the mode is allowed", () => {
  const modes = new AcpModes(
    { ...grok, modeAllowed: () => true },
    "auto",
    new TestClock(),
    plainText,
  );
  expect(modes.open(modeState("auto"))?.outcome).toBe("refused");
});

test("selection logs never include a peer's mode selector id", async () => {
  const state = (mode: string) => {
    const answer = ordinary(mode);
    answer.configOptions[0]!.id = "private-selector";
    return answer;
  };
  const run = await peer(
    state("plan"),
    ({ id, method }) =>
      method === "session/set_config_option" ? response(id, state(agentMode)) : "",
    "session/new",
    copilot,
  );
  await run.session.startTurn("work", []);
  expect(run.logs.filter((line) => line.startsWith("Selection"))).toEqual([
    "Selection mode confirmed=true superseded=0",
  ]);
  await run.session.close();
});

describe.each(["mode", "allow_all"])("Copilot confirms %s independently", (option) => {
  const setting = option === "allow_all";
  const initial = setting ? copilotSettings("on") : ordinary("plan");
  const selected = setting ? copilotSettings("off") : ordinary();
  const old = policyChange(initial);
  describe.each(["session/new", "restore", "switch"])("%s", (phase) => {
    const live = phase === "switch";
    const restoring = phase === "restore";
    const switchingMode = live && !setting;
    const hooks: AcpHooks = switchingMode
      ? {
          ...copilot,
          modes: { ask: agentMode, auto: "assisted" },
          permissionOption: { id: "allow_all", values: { ask: "off", auto: "off" } },
        }
      : copilot;
    function assisted(current: string) {
      const state = ordinary(current);
      state.configOptions[0]!.options.push({ value: "assisted", name: "Assisted" });
      return state;
    }
    const previous = switchingMode ? assisted(agentMode) : initial;
    const next = switchingMode ? assisted("assisted") : selected;
    const stale = policyChange(previous);
    const match = policyChange(next);
    const cases = [
      ["old then new", stale + match, next, "", true, 1],
      ["new then old", match + stale, next, "", false, 0],
      ["old then reply", stale, next, "", true, 1],
      ["late correction", stale, {}, match, true, 1],
      ["reversal before an empty reply", match + stale, {}, match, true, 1],
      ["drift immediately after confirmation", "", next, stale, true, 0],
      ["drift corrected before restoration", "", next, stale + match, true, 0],
      ["drift after update confirmation", stale, {}, match + stale, true, 1],
      ["contradictory reply", match, previous, "", false, 0],
    ] as const;
    const kept = new Set(
      phase === "session/new"
        ? [
            "old then new",
            "new then old",
            "late correction",
            "drift corrected before restoration",
            "contradictory reply",
          ]
        : ["drift corrected before restoration", "contradictory reply"],
    );
    test.each(cases.filter(([name]) => kept.has(name)))(
      "%s",
      async (_, before, answer, after, accepted, count) => {
        const run = await peer(
          restoring ? next : previous,
          () => "",
          live || restoring ? "session/new" : phase,
          hooks,
        );
        if (live && setting) await run.session.setMode("full-access");
        let result: Promise<boolean> | undefined;
        if (live || restoring) {
          await run.session.startTurn("work", []);
          await settle(() => expect(run.count("session/prompt")).toBe(1));
          run.send(
            grant(
              "held",
              live && setting
                ? { toolCall: { toolCallId: "trust", kind: "other", title: "Trust this folder?" } }
                : {},
            ),
          );
          await settle(() => expect(run.events.at(-1)?.type).toBe("request"));
          if (live)
            result = Promise.resolve(run.session.setMode(setting ? "ask" : "auto")).then(
              (r) => r.outcome === "switched",
            );
          else run.send(old);
          await settle(() => expect(selections(run)).toHaveLength(1));
          const pending = run.events.find((e) => e.type === "request")!;
          run.session.answer(pending.key, { kind: "approval", choice: "0" });
        } else
          result = Promise.resolve(run.session.startTurn("work", [])).then(
            () => true,
            () => false,
          );
        await settle(() => expect(selections(run)).toHaveLength(1));
        const request = selections(run)[0]!;
        expect(request.params.configId).toBe(option);
        run.send(before);
        await new Promise((resolve) => setImmediate(resolve));
        expect(run.count("session/prompt")).toBe(live || restoring ? 1 : 0);
        expect(JSON.stringify(run.sent)).not.toContain('"selected"');
        run.send(response(request.id, answer));
        if (after.startsWith(match)) {
          await new Promise((resolve) => setImmediate(resolve));
          expect(run.logs.some((line) => line.startsWith("Selection"))).toBe(false);
          expect(JSON.stringify(run.sent)).not.toContain('"selected"');
        }
        if (after) run.send(after);
        await settle(() =>
          expect(run.logs).toContain(
            `Selection ${option} confirmed=${accepted} superseded=${count}`,
          ),
        );
        if (after.includes(stale)) {
          await settle(() => expect(selections(run)).toHaveLength(2));
          expect(run.logs.join(" ")).toContain("restoring the session");
          expect(run.count("session/prompt")).toBe(live || restoring ? 1 : 0);
          expect(JSON.stringify(run.sent)).not.toContain('"selected"');
          run.send(response(selections(run)[1]!.id, next));
          await settle(() =>
            expect(run.logs.filter((line) => line.startsWith("Selection"))).toEqual([
              `Selection ${option} confirmed=true superseded=${count}`,
              `Selection ${option} confirmed=true superseded=0`,
            ]),
          );
        }
        if (live && !accepted && answer === next) {
          await settle(() => expect(selections(run)).toHaveLength(2));
          run.send(response(selections(run)[1]!.id, previous));
        }
        if (result) expect(await result).toBe(accepted);
        else if (accepted)
          await settle(() => expect(JSON.stringify(run.sent)).toContain('"selected"'));
        else await settle(() => expect(run.events.some((e) => e.type === "exited")).toBe(true));
        if (!live && !restoring)
          await settle(() => expect(run.count("session/prompt")).toBe(accepted ? 1 : 0));
        await run.session.close();
      },
    );
  });

  test("a match before the reply cannot survive the deadline", async () => {
    const run = await peer(initial, () => "", "session/new", copilot);
    const opening = expect(run.session.startTurn("never", [])).rejects.toThrow();
    await settle(() => expect(selections(run)).toHaveLength(1));
    run.send(policyChange(selected));
    await new Promise((resolve) => setImmediate(resolve));
    run.clock.advance(requestMs);
    run.send(response(selections(run)[0]!.id, selected));
    await opening;
    expect(run.logs).toContain(`Selection ${option} confirmed=false superseded=0`);
    expect(run.count("session/prompt")).toBe(0);
    await run.session.close();
  });
  test.each([true, false])("updates do not extend the deadline with reply=%s", async (replied) => {
    const run = await peer(initial, () => "", "session/new", copilot);
    const opening = expect(run.session.startTurn("never", [])).rejects.toThrow();
    await settle(() => expect(selections(run)).toHaveLength(1));
    run.send(old + (replied ? response(selections(run)[0]!.id, {}) : ""));
    await new Promise((resolve) => setImmediate(resolve));
    run.clock.advance(requestMs - 1);
    run.send(old);
    await new Promise((resolve) => setImmediate(resolve));
    expect(run.logs.some((line) => line.startsWith("Selection"))).toBe(false);
    run.clock.advance(1);
    await opening;
    expect(run.count("session/prompt")).toBe(0);
    expect(run.logs).toContain(`Selection ${option} confirmed=false superseded=1`);
    await run.session.close();
  });
});

test.each(["ask"] as const)("Copilot restores %s after a later on update", async (mode) => {
  const value = mode === "ask" ? "off" : "auto";
  const on = copilotSettings("on");
  const desired = copilotSettings(value);
  const run = await peer(on, () => "", "session/new", copilot);
  await run.session.setMode(mode);
  const opening = run.session.startTurn("work", []);
  await settle(() => expect(selections(run)).toHaveLength(1));
  run.send(policyChange(on) + policyChange(desired) + response(selections(run)[0]!.id, desired));
  await opening;
  await settle(() => expect(run.count("session/prompt")).toBe(1));
  run.send(policyChange(on));
  await settle(() => expect(selections(run)).toHaveLength(2));
  expect(selections(run).map((change) => change.params.value)).toEqual([value, value]);
  expect(JSON.stringify(run.events)).toContain("restoring the session");
  run.send(response(selections(run)[1]!.id, desired));
  await settle(() =>
    expect(run.logs.filter((line) => line.startsWith("Selection"))).toHaveLength(2),
  );
  await run.session.close();
});

test("a mode update cannot confirm the following setting selection", async () => {
  const plan = ordinary("plan");
  const agent = ordinary();
  const run = await peer(plan, () => "", "session/new", copilot);
  await run.session.setMode("full-access");
  const opening = run.session.startTurn("work", []);
  await settle(() => expect(selections(run)).toHaveLength(1));
  run.send(policyChange(plan) + policyChange(agent) + response(selections(run)[0]!.id, agent));
  await settle(() => expect(selections(run)).toHaveLength(2));
  expect(selections(run).map((change) => change.params.configId)).toEqual(["mode", "allow_all"]);
  run.send(policyChange(agent) + response(selections(run)[1]!.id, {}) + changed(agentMode));
  await new Promise((resolve) => setImmediate(resolve));
  expect(run.count("session/prompt")).toBe(0);
  run.clock.advance(requestMs - 1);
  run.send(policyChange(copilotSettings("on")));
  await opening;
  await settle(() => expect(run.count("session/prompt")).toBe(1));
  expect(run.logs.filter((line) => line.startsWith("Selection"))).toEqual([
    "Selection mode confirmed=true superseded=1",
    "Selection allow_all confirmed=true superseded=1",
  ]);
  await run.session.close();
});

test.each(["missing", "not-select"])(
  "a %s setting cannot be repaired by a good reply",
  async (bad) => {
    const run = await peer(
      copilotSettings("off"),
      ({ method, id }) =>
        method === "session/set_config_option"
          ? policyChange(copilotSettings(bad)) +
            policyChange(copilotSettings("auto")) +
            response(id, copilotSettings("auto"))
          : "",
      "session/new",
      copilot,
    );
    await run.session.setMode("auto");
    await expect(run.session.startTurn("never", [])).rejects.toThrow();
    expect(run.count("session/prompt")).toBe(0);
    await run.session.close();
  },
);

test.each(["no reply", "empty reply", "stale update without reply"])(
  "a live Copilot switch with %s cannot reuse stale settings after timeout",
  async (scenario) => {
    const run = await peer(copilotSettings("off"), () => "", "session/new", copilot);
    await run.session.startTurn("work", []);
    const switching = run.session.setMode("auto");
    await settle(() => expect(selections(run)).toHaveLength(1));
    if (scenario === "stale update without reply") {
      run.send(policyChange(copilotSettings("off")) + chunk("stale received"));
      await settle(() => expect(JSON.stringify(run.events)).toContain("stale received"));
    }
    if (scenario === "empty reply") {
      run.send(response(selections(run)[0]!.id, {}) + chunk("reply received"));
      await settle(() => expect(JSON.stringify(run.events)).toContain("reply received"));
    }
    run.clock.advance(requestMs);
    expect(await switching).toMatchObject({
      outcome: scenario === "empty reply" ? "refused" : "failed",
    });
    await settle(() => expect(run.events.at(-1)?.type).toBe("exited"));
    expect(run.events).toContainEqual(
      expect.objectContaining({ type: "turn-ended", outcome: "failed" }),
    );
    expect(run.count("session/prompt")).toBe(1);
    await run.session.close();
  },
);

test("Copilot restores an updated setting after refusal before releasing a decision", async () => {
  const run = await peer(copilotSettings("off"), () => "", "session/new", copilot);
  await run.session.startTurn("work", []);
  run.send(grant("pending"));
  await settle(() => expect(run.events.at(-1)?.type).toBe("request"));
  const pending = run.events.find((e) => e.type === "request")!;
  const switching = run.session.setMode("auto");
  await settle(() => expect(selections(run)).toHaveLength(1));
  run.session.answer(pending.key, { kind: "approval", choice: "0" });
  run.send(policyChange(copilotSettings("auto")) + refused(selections(run)[0]!.id));
  await settle(() => expect(selections(run)).toHaveLength(2));
  expect(selections(run)[1]!.params).toMatchObject({ configId: "allow_all", value: "off" });
  expect(run.sent.filter((m) => m.result)).toEqual([]);
  run.send(response(selections(run)[1]!.id, copilotSettings("off")));
  expect(await switching).toMatchObject({ outcome: "refused" });
  await settle(() =>
    expect(run.sent).toContainEqual(
      expect.objectContaining({
        id: "pending",
        result: { outcome: { outcome: "selected", optionId: "yes" } },
      }),
    ),
  );
  await run.session.close();
});

const finishPrompts = ({ method, id }: Message) =>
  method === "session/prompt"
    ? response(id, { stopReason: "end_turn" })
    : method === "_whaleshark/turn"
      ? response(id, {})
      : "";

test("a prompt during automatic Copilot restoration waits and then runs", async () => {
  const run = await peer(copilotSettings("off"), finishPrompts, "session/new", copilot);
  await run.session.startTurn("first", []);
  await settle(() => expect(run.events.at(-1)?.type).toBe("turn-ended"));
  run.send(policyChange(copilotSettings("on")));
  await settle(() => expect(selections(run)).toHaveLength(1));
  const next = Promise.resolve(run.session.startTurn("second", [])).then(
    () => "started",
    () => "failed",
  );
  await settle(() => expect(run.count("_whaleshark/turn")).toBe(1));
  await new Promise((resolve) => setImmediate(resolve));
  expect(run.count("session/prompt")).toBe(1);
  run.send(response(selections(run)[0]!.id, copilotSettings("off")));
  expect(await next).toBe("started");
  await settle(() => expect(run.count("session/prompt")).toBe(2));
  await run.session.close();
});

test("a second answer cannot replace a queued Copilot denial", async () => {
  const run = await peer(copilotSettings("off"), () => "", "session/new", copilot);
  await run.session.startTurn("work", []);
  run.send(grant("decision"));
  await settle(() => expect(run.events.at(-1)?.type).toBe("request"));
  const decision = run.events.find((e) => e.type === "request")!;
  const switching = run.session.setMode("auto");
  await settle(() => expect(selections(run)).toHaveLength(1));
  for (const choice of ["1", "0"]) run.session.answer(decision.key, { kind: "approval", choice });
  expect(run.sent.filter((m) => m.result)).toEqual([]);
  run.send(response(selections(run)[0]!.id, copilotSettings("auto")));
  expect(await switching).toEqual({ outcome: "switched" });
  await settle(() =>
    expect(run.sent.filter((m) => m.result).map((m) => m.result)).toEqual([
      { outcome: { outcome: "selected", optionId: "no" } },
    ]),
  );
  await run.session.close();
});

test("Antigravity denies immediately and cancels new requests during a mode switch", async () => {
  const run = await peer(config("default"), () => "");
  await run.session.setMode("ask");
  await run.session.startTurn("work", []);
  run.send(grant("pending"));
  await settle(() => expect(run.events.at(-1)?.type).toBe("request"));
  const pending = run.events.find((e) => e.type === "request")!;
  const switching = run.session.setMode("auto");
  await settle(() => expect(selections(run)).toHaveLength(1));
  run.session.answer(pending.key, { kind: "approval", choice: "1" });
  run.send(grant("during"));
  await settle(() =>
    expect(run.sent.filter((m) => m.result)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: "pending",
          result: { outcome: { outcome: "selected", optionId: "no" } },
        }),
        expect.objectContaining({ id: "during", result: { outcome: { outcome: "cancelled" } } }),
      ]),
    ),
  );
  run.send(response(selections(run)[0]!.id, config("auto")));
  expect(await switching).toEqual({ outcome: "switched" });
  await run.session.close();
});

test("Copilot cancels a permission received during automatic restoration", async () => {
  const run = await peer(copilotSettings("off"), () => "", "session/new", copilot);
  await run.session.startTurn("work", []);
  run.send(policyChange(copilotSettings("on")));
  await settle(() => expect(selections(run)).toHaveLength(1));
  run.send(grant("during"));
  await settle(() =>
    expect(run.sent).toContainEqual(
      expect.objectContaining({ id: "during", result: { outcome: { outcome: "cancelled" } } }),
    ),
  );
  expect(run.events.some((e) => e.type === "request")).toBe(false);
  run.send(response(selections(run)[0]!.id, copilotSettings("off")));
  await run.session.close();
});

test.each(["session/load"])(
  "Copilot emits no duplicate reference across prompts after %s",
  async (method) => {
    const run = await peer(copilotSettings("off"), finishPrompts, method, copilot);
    for (const text of ["first", "second"]) {
      await run.session.startTurn(text, []);
      await settle(() =>
        expect(run.events.filter((e) => e.type === "turn-ended")).toHaveLength(
          text === "first" ? 1 : 2,
        ),
      );
    }
    expect(run.count("session/prompt")).toBe(2);
    expect(run.events.filter((e) => e.type === "reference")).toEqual(
      method === "session/new" ? [{ type: "reference", reference: "a1" }] : [],
    );
    await run.session.close();
  },
);

test.each(["session closes", "output ends"])(
  "Copilot ignores a late prompt write after the %s",
  async (end) => {
    const write = vi.fn<(done: AgentWriteCallback, options: AgentProcessOptions) => void>();
    const run = await peer(
      copilotSettings("off"),
      () => "",
      "session/new",
      copilot,
      undefined,
      write,
    );
    await run.session.startTurn("work", []);
    await settle(() => expect(write).toHaveBeenCalledOnce());
    const [done, options] = write.mock.calls[0]!;
    if (end === "session closes") await run.session.close();
    else options.onOutputEnd!();
    done("written");
    expect(run.events.filter((e) => e.type === "reference")).toEqual([]);
    await run.session.close();
  },
);

test("Copilot immediately withdraws verification on an unsolicited mode change", () => {
  const modes = new AcpModes(copilot, "ask", new TestClock(), plainText);
  modes.open(copilotSettings("off"));
  expect(modes.verified).toBe(true);
  expect(
    modes.update({
      sessionUpdate: "current_mode_update",
      currentModeId: agentMode.replace("#agent", "#plan"),
    }),
  ).toBe(true);
  expect(modes.verified).toBe(false);
});

test.each(["failed", "skipped"] as const)(
  "Copilot saves no reference for a %s prompt write",
  async (result) => {
    const stdin = new Writable({
      write(_chunk, _encoding, done) {
        done(new Error("write failed"));
      },
    });
    if (result === "skipped") stdin.end();
    const completed = vi.fn<AgentWriteCallback>();
    const run = await peer(
      ordinary(),
      () => "",
      "session/new",
      copilot,
      undefined,
      (done, options, text) => {
        const child = Object.assign(new EventEmitter(), { stdin }) as unknown as ChildProcess;
        new AgentProcess(child, options).write(text, (status) => {
          done(status);
          completed(status);
        });
      },
    );
    await run.session.startTurn("work", []);
    await settle(() => expect(completed).toHaveBeenCalledWith(result));
    expect(run.events.filter((e) => e.type === "reference")).toEqual([]);
    await run.session.close();
  },
);

test("Copilot saves its reference only after the first prompt write completes", async () => {
  const writes: AgentWriteCallback[] = [];
  const run = await peer(
    ordinary(),
    () => "",
    "session/new",
    copilot,
    undefined,
    (done) => writes.push(done),
  );
  await run.session.startTurn("work", []);
  await settle(() => expect(writes).toHaveLength(1));
  expect(run.events.filter((e) => e.type === "reference")).toEqual([]);
  writes[0]!("written");
  expect(run.events.filter((e) => e.type === "reference")).toEqual([
    { type: "reference", reference: "a1" },
  ]);
  await run.session.close();
});

test("a failed permission exchange with no policy evidence closes without narrowing the offer", async () => {
  const initial = ordinary();
  initial.configOptions[2]!.options.push({ value: "auto", name: "Assisted" });
  const run = await peer(
    initial,
    ({ method, id }) =>
      method === "session/set_config_option"
        ? line({ id, error: { code: -32603, message: "unrelated" } })
        : "",
    "session/new",
    copilot,
  );
  await run.session.startTurn("work", []);
  expect(await run.session.setMode("auto")).toMatchObject({ outcome: "failed" });
  expect(run.events.some((e) => e.type === "mode-refused")).toBe(false);
  expect(run.events).toContainEqual(
    expect.objectContaining({ type: "turn-ended", outcome: "failed" }),
  );
  await run.session.close();
});

test("Copilot refuses an empty selection reply without a confirming update", async () => {
  const initial = ordinary();
  initial.configOptions[2]!.currentValue = "on";
  const run = await peer(
    initial,
    ({ method, id }) => (method === "session/set_config_option" ? response(id, {}) : ""),
    "session/new",
    copilot,
  );
  const failure = expect(run.session.startTurn("never", [])).rejects.toThrow(
    "does not offer this mode",
  );
  await settle(() => expect(run.count("session/set_config_option")).toBe(1));
  await new Promise((resolve) => setImmediate(resolve));
  run.clock.advance(30_000);
  await failure;
  expect(run.count("session/prompt")).toBe(0);
  await run.session.close();
});

test("Copilot cannot open if initialization reports automation", async () => {
  const run = await peer(ordinary(), () => "", "session/new", copilot, {
    "github.com/copilot": { interactive: false },
  });
  await expect(run.session.startTurn("never", [])).rejects.toThrow();
  expect(run.count("session/new")).toBe(0);
  await run.session.close();
});

test.each([sandboxHooks, antigravity])(
  "$name checks whether a child needs its own evidence",
  async (hooks) => {
    const run = await peer(
      hooks === sandboxHooks ? ordinary() : modeState("default"),
      () => "",
      "session/new",
      hooks,
    );
    await run.session.startTurn("child", []);
    run.send(
      line({
        method: "session/update",
        params: {
          sessionId: "a1",
          update: { sessionUpdate: "subagent_update", sessionId: "child" },
        },
      }) +
        policyChange(ordinary(agentMode, "Interactive", "on"), "child") +
        grant("child-request", { sessionId: "child" }) +
        grant("parent-request"),
    );
    await settle(() => expect(JSON.stringify(run.sent)).toContain("parent-request"));
    const requests = run.events.filter((event) => event.type === "request");
    if (hooks === sandboxHooks) {
      expect(requests).toMatchObject([
        { details: { kind: "approval", reason: "From a subagent." } },
      ]);
      expect(JSON.stringify(run.sent)).not.toContain("child-request");
    } else {
      expect(requests).toHaveLength(0);
      expect(JSON.stringify(run.sent)).toContain("child-request");
    }
    expect(run.sent.filter((message) => message.result)).toHaveLength(
      hooks === sandboxHooks ? 1 : 2,
    );
    expect(run.sent.at(-1)?.result).toMatchObject({ outcome: { optionId: "yes" } });
    await run.session.close();
  },
);

test.each([
  [
    "a mode option of the wrong type",
    {
      ...legacy(agentMode),
      configOptions: [
        ...policy(),
        { id: "mode", category: "mode", type: "boolean", currentValue: agentMode },
      ],
    },
  ],
  ["autopilot as an ordinary choice", ordinary(agentMode, "Autopilot")],
  ["automation", { ...ordinary(), _meta: { "github.com/copilot": { interactive: false } } }],
  [
    "two off choices",
    {
      configOptions: [
        ...ordinary().configOptions.slice(0, 2),
        {
          ...policy()[1],
          options: [
            { value: "off", name: "Off" },
            { value: "off", name: "On" },
          ],
        },
      ],
    },
  ],
] as const)("Copilot refuses %s before sending work", async (_, initial) => {
  const run = await peer(initial, () => "", "session/new", copilot);
  await expect(run.session.startTurn("never", [])).rejects.toThrow();
  expect(run.count("session/prompt")).toBe(0);
  await run.session.close();
});

test.each([
  ["a legacy reply naming plan", true, legacy(agentMode, "Plan"), ""],
  [
    "an update without permissions",
    false,
    ordinary(),
    policyChange({ configOptions: ordinary().configOptions.slice(0, 2) }),
  ],
  ["an update naming autopilot", false, ordinary(), policyChange(ordinary(agentMode, "Autopilot"))],
  [
    "a conflicting update after the reply",
    false,
    ordinary(),
    "",
    policyChange({ configOptions: ordinary().configOptions.slice(0, 2) }),
  ],
] as const)("Copilot refuses %s during selection", async (_, old, result, before, after = "") => {
  const method = old ? "session/set_mode" : "session/set_config_option";
  const run = await peer(
    old ? legacy("plan") : ordinary("plan"),
    (msg) => (msg.method === method ? before + response(msg.id, result) + after : ""),
    "session/new",
    copilot,
  );
  await expect(run.session.startTurn("never", [])).rejects.toThrow();
  expect(run.count(method)).toBe(1);
  expect(run.count("session/prompt")).toBe(0);
  await run.session.close();
});

test.each([1024, 1025])("Copilot checks option ids and values of length %i", (length) => {
  const value = "x".repeat(length);
  const valid = length === 1 || length === 1024;
  expect(copilotPolicy([...policy(), { id: value }])).toBe(valid);
  const [second, first] = policy();
  expect(
    copilotPolicy([{ ...first, options: [...first.options, { value, name: "Other" }] }, second]),
  ).toBe(valid);
});

test("Copilot's choices for full access count only when each is named as what it does", () => {
  const [sandbox, access] = policy();
  const withNames = (names: Record<string, string>) => {
    const options = access!.options.map(({ value }) => ({ value, name: names[value]! }));
    return copilotPolicy([sandbox, { ...access, options }]);
  };
  expect(withNames({ off: "Off", on: "On" })).toBe(true);
  expect(withNames({ off: "On", on: "Off" })).toBe(false);
  expect(withNames({ off: "Ask", on: " OFF " })).toBe(false);
});

test("a partial policy update cannot promote ask to full access", async () => {
  const run = await peer(
    ordinary(agentMode, "Interactive", "on"),
    () => "",
    "session/new",
    sandboxHooks,
  );
  await run.session.setMode("ask");
  await run.session.startTurn("work", []);
  run.send(policyChange({ configOptions: policy() }) + chunk("partial"));
  await settle(() => expect(JSON.stringify(run.events)).toContain("partial"));
  const result = await run.session.setMode("full-access");
  run.send(grant("after"));
  await settle(() =>
    expect(run.events.some((e) => e.type === "request") || run.sent.some((m) => m.result)).toBe(
      true,
    ),
  );
  expect(result.outcome).toBe("refused");
  expect(run.events).toContainEqual(
    expect.objectContaining({
      type: "request",
      details: expect.objectContaining({ kind: "approval" }),
    }),
  );
  expect(JSON.stringify(run.sent)).not.toContain('"selected"');
  run.send(policyChange(ordinary()) + chunk("complete"));
  await settle(() => expect(JSON.stringify(run.events)).toContain("complete"));
  expect(await run.session.setMode("full-access")).toEqual({ outcome: "switched" });
  await run.session.close();
});

test.each(["on", "off"])(
  "a partially applied switch must reverify full access with sandbox %s",
  async (sandbox) => {
    const state = (current: string, sandbox = "off") => {
      const [selector, ...policy] = ordinary(current, "Interactive", sandbox).configOptions;
      return {
        configOptions: [
          { ...selector, options: [...selector.options, { value: "assisted", name: "Assisted" }] },
          ...policy,
        ],
      };
    };
    const run = await peer(
      state(agentMode),
      ({ method, id, params }) => {
        if (method !== "session/set_config_option") return "";
        if (params.value === "assisted")
          return (
            policyChange(state("assisted")) +
            line({ id, error: { code: -32603, message: "Switch failed" } })
          );
        return grant("during") + response(id, state(agentMode, sandbox));
      },
      "session/new",
      sandboxHooks,
    );
    await run.session.startTurn("work", []);
    expect(await run.session.setMode("auto")).toMatchObject({ outcome: "failed" });
    expect(
      run.sent.filter((m) => m.method === "session/set_config_option").map((m) => m.params.value),
    ).toEqual(["assisted", agentMode]);
    expect(JSON.stringify(run.sent)).not.toContain('"selected"');
    if (sandbox === "on")
      expect(run.events).toContainEqual(
        expect.objectContaining({ type: "turn-ended", outcome: "failed" }),
      );
    else {
      run.send(grant("after"));
      await settle(() =>
        expect(run.sent.at(-1)?.result).toEqual({
          outcome: { outcome: "selected", optionId: "yes" },
        }),
      );
    }
    await run.session.close();
  },
);

const optionState = (model: string, mode = "accept-edits") => ({
  configOptions: [
    ...config(mode).configOptions,
    {
      id: "engine",
      type: "select",
      category: "model",
      currentValue: model,
      options: ["one", "two", "three"].map((value) => ({ value, name: value })),
    },
  ],
});
const updateOf = (update: object, sessionId = "a1") =>
  line({ method: "session/update", params: { sessionId, update } });

test("only the active session reports tokens before and after the reply", async () => {
  const call = {
    sessionUpdate: "token_usage",
    model: "one",
    usage: { inputTokens: 8, outputTokens: 2, totalTokens: 10 },
  };
  const run = await peer(
    optionState("one"),
    ({ method, id }) => {
      if (method === "session/new") return updateOf(call);
      if (method !== "session/prompt") return "";
      return (
        updateOf(call, "other") +
        updateOf(call) +
        response(id, { stopReason: "end_turn" }) +
        updateOf({ ...call, model: "two" }) +
        updateOf(call, "other") +
        updateOf({ sessionUpdate: "available_commands_update", availableCommands: [] })
      );
    },
    "session/new",
    { ...conversationHooks, promptUsage: copilot.promptUsage },
  );
  await run.session.startTurn("work", []);
  await settle(() => expect(run.events.at(-1)?.type).toBe("commands"));
  expect(run.events.filter((event) => event.type === "turn-ended")).toMatchObject([
    { outcome: "done", usagePending: true },
  ]);
  expect(run.sent[0]?.params.clientCapabilities).toMatchObject({
    session: { tokenUsage: {}, notices: {}, compaction: {} },
  });
  expect(run.events.filter((event) => event.type === "usage")).toMatchObject([
    { input: 8, output: 2, model: "one" },
    { input: 8, output: 2, model: "two", late: true },
  ]);
  await run.session.close();
});

test("a call between prompts counts once when the session total catches up", async () => {
  const counts = { inputTokens: 8, outputTokens: 2, totalTokens: 10 };
  const cumulative = (input: number) =>
    updateOf({
      sessionUpdate: "usage_update",
      size: 100,
      used: input,
      cumulativeUsage: { inputTokens: input, outputTokens: 2, totalTokens: input + 2 },
    });
  let first = true;
  const run = await peer(
    optionState("one"),
    ({ method, id }) => {
      if (method === "_whaleshark/turn") return response(id, {});
      if (method !== "session/prompt") return "";
      const update = first ? "" : cumulative(11);
      first = false;
      return update + response(id, { stopReason: "end_turn" });
    },
    "session/new",
    { ...conversationHooks, promptUsage: copilot.promptUsage },
  );
  await run.session.startTurn("first", []);
  await settle(() => expect(run.events.at(-1)?.type).toBe("turn-ended"));
  run.send(updateOf({ sessionUpdate: "token_usage", model: "two", usage: counts }) + cumulative(9));
  await run.session.startTurn("next", []);
  await settle(() =>
    expect(run.events.filter((event) => event.type === "turn-ended")).toHaveLength(2),
  );
  expect(run.events.filter((event) => event.type === "usage" && !event.totalsOnly)).toMatchObject([
    { model: "two", input: 8, output: 2, late: true },
    { model: null, input: 1, output: 0, late: true },
    { model: "one", input: 2, output: 0 },
  ]);
  expect(run.events.filter((event) => event.type === "context")).toHaveLength(1);
  await run.session.close();
});

test("the prompt reply can complete cache counts from a running model breakdown", async () => {
  const counts = { totalTokens: 30, inputTokens: 20, outputTokens: 10 };
  const models = [
    { model: "one", usage: { totalTokens: 20, inputTokens: 20 } },
    { model: "two", usage: { totalTokens: 10, outputTokens: 10 } },
  ];
  const update = updateOf({
    sessionUpdate: "usage_update",
    size: 100,
    used: 30,
    cumulativeUsage: { ...counts, models },
  });
  const run = await peer(
    optionState("three"),
    ({ method, id }) => {
      if (method !== "session/prompt") return "";
      return (
        update +
        response(id, {
          stopReason: "end_turn",
          usage: { ...counts, cachedReadTokens: 3, cachedWriteTokens: 0, thoughtTokens: 0 },
        })
      );
    },
    "session/new",
    { ...conversationHooks, promptUsage: copilot.promptUsage },
  );
  await run.session.startTurn("work", []);
  await settle(() => expect(run.events.at(-1)?.type).toBe("turn-ended"));
  expect(run.events.filter((event) => event.type === "usage")).toMatchObject([
    { model: "one", input: 17, cacheRead: 3, output: 0, more: true },
    { model: "two", input: 0, cacheRead: 0, output: 10 },
  ]);
  await run.session.close();
});

test.each([true, false])(
  "a request cancellation follows a stop only when sent (%s)",
  async (stop) => {
    const run = await peer(optionState("one"), () => "", "session/new", conversationHooks);
    await run.session.startTurn("work", []);
    await settle(() => expect(run.count("session/prompt")).toBe(1));
    if (stop) {
      run.session.interrupt();
      await settle(() => expect(run.count("session/cancel")).toBe(1));
    }
    const id = run.sent.find((message) => message.method === "session/prompt")!.id;
    run.send(line({ id, error: { code: -32800, message: "Shutting down" } }));
    await settle(() => expect(run.events.at(-1)?.type).toBe("turn-ended"));
    expect(run.events.at(-1)).toEqual({
      type: "turn-ended",
      ...(stop ? { outcome: "interrupted" } : { outcome: "failed", error: "Shutting down" }),
    });
    await run.session.close();
  },
);

test("a conflicting ordered model update cannot confirm a switch, nor can an old reply", async () => {
  const run = await peer(optionState("one"), () => "", "session/new", {
    ...conversationHooks,
    defaults: undefined,
  });
  await run.session.startTurn("work", []);
  const next = async (index: number) =>
    settle(() => {
      const message = run.sent.filter((msg) => msg.method === "session/set_config_option")[index];
      expect(message).toBeDefined();
      return message!;
    });
  const first = run.session.setModel("two", null);
  const write = await next(0);
  run.send(
    updateOf({ sessionUpdate: "config_option_update", ...optionState("three") }) +
      response(write.id, optionState("two")),
  );
  const restore = await next(1);
  expect(restore.params.value).toBe("one");
  run.send(response(restore.id, optionState("one")));
  expect(await first).toMatchObject({ outcome: "refused" });
  const second = run.session.setModel("three", null);
  const last = await next(2);
  run.send(
    response(write.id, optionState("two")) +
      response(last.id, optionState("three")) +
      chunk("three"),
  );
  expect(await second).toEqual({ outcome: "switched" });
  await settle(() =>
    expect(run.events.at(-1)).toMatchObject({ type: "item-added", content: { model: "three" } }),
  );
  await run.session.close();
});

test("the latest commands between turns replace authority, while late and unrelated turn facts are ignored", async () => {
  const run = await peer(
    optionState("one"),
    ({ id, method }) =>
      method === "session/prompt"
        ? response(id, { stopReason: "end_turn" })
        : method === "_whaleshark/turn"
          ? response(id, {})
          : "",
    "session/new",
    conversationHooks,
  );
  const commands = (availableCommands: unknown) =>
    updateOf({ sessionUpdate: "available_commands_update", availableCommands });
  await run.session.startTurn("work", []);
  await settle(() => expect(run.events.at(-1)?.type).toBe("turn-ended"));
  run.send(
    commands([{ name: "compact" }]) +
      commands({}) +
      updateOf({ sessionUpdate: "usage_update", used: 3, size: 5 }) +
      updateOf({ sessionUpdate: "compaction_update", compactionId: "late", status: "completed" }),
  );
  await expect(run.session.compact()).rejects.toThrow(/compaction command/);
  run.send(commands([{ name: "compact" }, null]));
  await expect(run.session.compact()).rejects.toThrow(/compaction command/);
  run.send(
    commands([]) +
      updateOf(
        { sessionUpdate: "available_commands_update", availableCommands: [{ name: "compact" }] },
        "elsewhere",
      ),
  );
  await expect(run.session.compact()).rejects.toThrow(/compaction command/);
  expect(
    run.events.filter((event) => event.type === "commands").map((event) => event.commands),
  ).toEqual([
    [{ name: "compact", description: null, hint: null }],
    [{ name: "compact", description: null, hint: null }],
    [],
  ]);
  expect(run.events.some((event) => event.type === "context" || event.type === "item-added")).toBe(
    false,
  );
  expect(run.count("session/prompt")).toBe(1);
  await run.session.close();
});

test("twenty steers waiting for preparation fill the session queue", async () => {
  const run = await peer(optionState("one"), () => "", "session/new", conversationHooks);
  try {
    await run.session.startTurn("work", []);
    for (let i = 1; i < 20; i++) run.session.steer(String(i), "/plan", []);
    run.session.steer("twentieth", "last", []);
    run.session.steer("overflow", "too many", []);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(run.events.filter((event) => event.type === "message-pending")).toEqual([
      { type: "message-pending", key: "twentieth", pending: true },
    ]);
    expect(run.count("session/prompt")).toBe(2);
  } finally {
    await run.session.close();
  }
});

test("twenty unresolved receipts fill the session queue even when the link has answered", async () => {
  const run = await peer(
    optionState("one"),
    ({ id, method, params }) =>
      method === "session/prompt" && params._meta ? response(id, { stopReason: "end_turn" }) : "",
    "session/new",
    conversationHooks,
  );
  await run.session.startTurn("work", []);
  for (let index = 0; index < 20; index++) {
    run.session.steer(String(index), "same", []);
    await settle(() => expect(run.count("session/prompt")).toBe(index + 2));
  }
  run.session.steer("too many", "same", []);
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(
    run.events.filter((event) => event.type === "message-pending").map((event) => event.key),
  ).toEqual(Array.from({ length: 20 }, (_, i) => String(i)));
  const prompt = run.sent.find((msg) => msg.method === "session/prompt")!;
  const first = run.sent.filter((msg) => msg.method === "session/prompt")[1]!;
  const token = (first.params._meta as { receipt: string }).receipt;
  run.send(
    updateOf({ sessionUpdate: "accepted", token }, "other") +
      updateOf({ sessionUpdate: "user_message_chunk", token }) +
      chunk("barrier"),
  );
  await settle(() => expect(run.events.at(-1)?.type).toBe("item-added"));
  expect(run.events.filter((event) => event.type === "message-taken")).toHaveLength(0);
  expect(run.count("session/prompt")).toBe(21);
  run.send(
    response(prompt.id, { stopReason: "end_turn" }) +
      updateOf({ sessionUpdate: "accepted", token }) +
      chunk("late"),
  );
  await settle(() => expect(run.events.at(-1)).toEqual({ type: "message-taken", key: "0" }));
  run.clock.advance(30000);
  await settle(() => expect(run.events.at(-1)?.type).toBe("exited"));
  expect(run.events.filter((event) => event.type === "turn-ended")).toMatchObject([
    { outcome: "failed" },
  ]);
  await run.session.close();
});

const pair = (model: string, level: string, mode?: string) => ({
  configOptions: [
    ...optionState(model, mode).configOptions,
    {
      category: "thought_level",
      id: "level",
      type: "select",
      currentValue: level,
      options: ["low", "medium", "high"].map((value) => ({ value })),
    },
  ],
});
const original = pair("one", "low");
const changedModel = pair("two", "low");
const changedLevel = pair("one", "high");
const bothChanged = pair("two", "high");
const reportPair = (state: object) => updateOf({ sessionUpdate: "config_option_update", ...state });

test.each([
  ["two earlier reports", [original, original], changedModel, [], ["two"], "switched"],
  ["no model options", [config("accept-edits")], changedModel, [], ["two"], "switched"],
  ["an invalid model", [pair("unknown", "low")], changedModel, [], ["two", "one"], "refused"],
  ["a third level", [pair("one", "medium")], changedLevel, [], ["high", "low"], "refused"],
  [
    "a wrong result between matches",
    [changedModel],
    original,
    [changedModel],
    ["two", "one"],
    "refused",
  ],
  ["a reversal after the result", [], changedModel, [original], ["two"], "refused"],
  ["a different model in the result", [], bothChanged, [changedLevel], ["high", "low"], "refused"],
] as const)(
  "a model or level request with %s",
  async (_, before, result, after, expected, outcome) => {
    const writes: unknown[] = [];
    const run = await peer(
      original,
      ({ method, id, params }) => {
        if (method !== "session/set_config_option") return "";
        writes.push(params.value);
        if (writes.length > 1) return response(id, original);
        return (
          before.map(reportPair).join("") + response(id, result) + after.map(reportPair).join("")
        );
      },
      "session/new",
      conversationHooks,
    );
    try {
      await run.session.startTurn("work", []);
      const level = expected[0] === "high";
      const change = await run.session.setModel(level ? "one" : "two", level ? "high" : "low");
      expect(change.outcome).toBe(outcome);
      expect(writes).toEqual(expected);
    } finally {
      await run.session.close();
    }
  },
);

test("a level reversal after the result restores the model changed at the first step", async () => {
  const writes: unknown[] = [];
  const run = await peer(
    original,
    ({ method, id, params }) => {
      if (method !== "session/set_config_option") return "";
      writes.push(params.value);
      if (params.value === "two") return response(id, changedModel);
      if (params.value === "high") return response(id, bothChanged) + reportPair(changedModel);
      return response(id, original);
    },
    "session/new",
    conversationHooks,
  );
  try {
    await run.session.startTurn("work", []);
    expect((await run.session.setModel("two", "high")).outcome).toBe("refused");
    expect(writes).toEqual(["two", "high", "one"]);
  } finally {
    await run.session.close();
  }
});

test("an earlier model report leaves mode verification to the mode handler", async () => {
  const run = await peer(
    original,
    ({ method, id }) =>
      method === "session/set_config_option"
        ? reportPair(pair("one", "low", "default")) + response(id, changedModel)
        : "",
    "session/new",
    conversationHooks,
  );
  try {
    await run.session.startTurn("work", []);
    expect((await run.session.setModel("two", "low")).outcome).toBe("failed");
    expect(run.count("session/set_config_option")).toBe(1);
  } finally {
    await run.session.close();
  }
});

test("a matching model report cannot replace the reply at the deadline", async () => {
  const run = await peer(original, () => "", "session/new", conversationHooks);
  try {
    await run.session.startTurn("work", []);
    expect(await run.session.setModel("one", "low")).toEqual({ outcome: "switched" });
    expect(run.count("session/set_config_option")).toBe(0);
    const change = run.session.setModel("two", "low");
    await settle(() => expect(run.count("session/set_config_option")).toBe(1));
    run.send(reportPair(changedModel));
    run.clock.advance(9000);
    expect((await change).outcome).toBe("failed");
  } finally {
    await run.session.close();
  }
});

test.each(["model", "level"])(
  "a refused %s write waits for the following change before restoring",
  async (which) => {
    const initial = pair("one", "low");
    const writes: unknown[] = [];
    const run = await peer(
      initial,
      ({ method, id, params }) => {
        if (method !== "session/set_config_option") return "";
        writes.push(params.value);
        if (writes.length > 1) return response(id, initial);
        const changed = which === "model" ? pair("two", "low") : pair("one", "high");
        return (
          line({ id, error: { code: -32602, message: "Refused" } }) +
          updateOf({ sessionUpdate: "config_option_update", ...changed })
        );
      },
      "session/new",
      conversationHooks,
    );
    try {
      await run.session.startTurn("work", []);
      const change =
        which === "model" ? run.session.setModel("two", null) : run.session.setModel("one", "high");
      expect(await change).toMatchObject({ outcome: "refused" });
      expect(writes).toEqual(which === "model" ? ["two", "one"] : ["high", "low"]);
      run.send(chunk("after"));
      await settle(() =>
        expect(run.events.at(-1)).toMatchObject({ type: "item-added", content: { model: "one" } }),
      );
    } finally {
      await run.session.close();
    }
  },
);

test("a malformed command past the display limit still prevents compaction", async () => {
  const run = await peer(
    optionState("one"),
    ({ id, method }) =>
      method === "session/prompt"
        ? response(id, { stopReason: "end_turn" })
        : method === "_whaleshark/turn"
          ? response(id, {})
          : "",
    "session/new",
    conversationHooks,
  );
  try {
    await run.session.startTurn("work", []);
    await settle(() => expect(run.events.at(-1)?.type).toBe("turn-ended"));
    const commands = Array.from({ length: 500 }, (_, i) => ({ name: i ? String(i) : "compact" }));
    const offer = (tail: unknown) =>
      run.send(
        updateOf({
          sessionUpdate: "available_commands_update",
          availableCommands: [...commands, tail],
        }),
      );
    offer(null);
    await expect(run.session.compact()).rejects.toThrow(/compaction command/);
    expect(run.count("session/prompt")).toBe(1);
    offer({ name: "extra" });
    await run.session.compact();
    await settle(() => expect(run.count("session/prompt")).toBe(2));
  } finally {
    await run.session.close();
  }
});

test("a stop after steering preparation starts invalidates that prompt before handoff", async () => {
  let started: () => void = () => {};
  const preparing = new Promise<void>((resolve) => {
    started = resolve;
  });
  const run = await peer(optionState("one"), () => "", "session/new", {
    ...conversationHooks,
    steer: {
      ...conversationHooks.steer!,
      metadata(token) {
        started();
        return { receipt: token };
      },
    },
  });
  await run.session.startTurn("work", []);
  run.session.steer("one", "later", []);
  await preparing;
  run.session.interrupt();
  await settle(() => expect(run.count("session/cancel")).toBe(1));
  expect(run.events.some((e) => e.type === "message-pending")).toBe(false);
  expect(run.count("session/prompt")).toBe(1);
  await run.session.close();
});

test("a receipt takes just its matching key once before either answer", async () => {
  const run = await peer(optionState("one"), () => "", "session/new", conversationHooks);
  await run.session.startTurn("work", []);
  run.session.steer("first", "same", []);
  run.session.steer("second", "same", []);
  await settle(() => expect(run.count("session/prompt")).toBe(3));
  const tokens = run.sent
    .filter((m) => m.method === "session/prompt" && m.params._meta)
    .map((m) => (m.params._meta as { receipt: string }).receipt);
  expect(tokens[0]).not.toBe(tokens[1]);
  const receipt = (token: string | undefined) => updateOf({ sessionUpdate: "accepted", token });
  run.send(
    receipt("unrelated") +
      receipt(tokens[1]) +
      receipt(tokens[1]) +
      receipt(tokens[0]) +
      chunk("after"),
  );
  await settle(() => expect(run.events.at(-1)?.type).toBe("item-added"));
  expect(run.events.filter((e) => e.type === "message-taken")).toEqual([
    { type: "message-taken", key: "second" },
    { type: "message-taken", key: "first" },
  ]);
  await run.session.close();
});

test("the last ten seconds of a listing are reserved for cleanup", async () => {
  const clock = new TestClock();
  const home = mkdtempSync(join(tmpdir(), "ws-acp-deadline-"));
  folders.push(home);
  const methods: string[] = [];
  fake.spawn = (options) => ({
    ...answeringProcess(options),
    write(text: string, written: AgentWriteCallback) {
      written("written");
      const { id, method } = JSON.parse(text) as Message;
      methods.push(method);
      if (method === "initialize") {
        clock.advance(9500);
        options.onOutput(
          response(id, {
            protocolVersion: 1,
            agentCapabilities: { sessionCapabilities: { delete: {} } },
          }),
        );
      } else if (method === "session/new") {
        clock.advance(9500);
        options.onOutput(response(id, { sessionId: "a1", ...optionState("one") }));
      }
    },
  });
  const adapter = acpAdapter(
    { ...conversationHooks, readVersion: async () => [99, 0, 0] },
    {
      locate: () => acpStandIn(),
      clock,
      versions: acpVersions,
    },
  );
  const listing = adapter.listModels({
    clean: plainText,
    env: { HOME: home, PATH: "" },
    signal: new AbortController().signal,
  });
  const failed = expect(listing).rejects.toThrow(/could not list/);
  await settle(() => expect(methods).toContain("session/set_config_option"));
  clock.advance(999);
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(methods).not.toContain("session/delete");
  clock.advance(1);
  await settle(() => expect(methods).toContain("session/delete"));
  clock.advance(9999);
  expect(clock.pending).toBe(1);
  clock.advance(1);
  await failed;
  expect(clock.pending).toBe(0);
});

const liveGrant = () => ({
  token: "k" + "z".repeat(42),
  url: "http://127.0.0.1:2345/mcp",
  preAllowed: ["show_message"],
  servers: [],
  release: vi.fn(),
  confirmServers: vi.fn(),
});

async function toolPeer(hooks: AcpHooks = { ...acpTest, tools: true }) {
  const tools = liveGrant();
  let peer!: AgentProcessOptions;
  const run = await openWith(
    hooks,
    (options) => {
      peer = options;
      return {
        ...answeringProcess(options),
        write(text: string, written: AgentWriteCallback) {
          written("written");
          const { id, method } = JSON.parse(text) as Message;
          if (!method) return;
          setImmediate(() => {
            if (method === "initialize")
              options.onOutput(
                response(id, {
                  protocolVersion: 1,
                  agentCapabilities: {
                    sessionCapabilities: { resume: {} },
                    mcpCapabilities: { http: true },
                  },
                }),
              );
            else if (method === "session/new")
              options.onOutput(response(id, { sessionId: "a1", ...modeState("accept-edits") }));
            else if (method !== "session/prompt") options.onOutput(response(id, {}));
          });
        },
      };
    },
    new TestClock(),
    undefined,
    tools,
  );
  await run.session.startTurn("first", []);
  return { ...run, tools, peer };
}

test.each(["stdout", "exit"])("the grant ends immediately on %s alone", async (reason) => {
  const { peer, tools, session } = await toolPeer();
  expect(tools.release).not.toHaveBeenCalled();
  if (reason === "stdout") peer.onOutputEnd?.();
  else peer.onExit({ code: 0, signal: null });
  expect(tools.confirmServers).toHaveBeenLastCalledWith([]);
  expect(tools.release).toHaveBeenCalledOnce();
  if (reason === "stdout") peer.onExit({ code: 0, signal: null });
  await session.close();
  expect(tools.release).toHaveBeenCalledOnce();
});

test("agent-enforced full access keeps its own decision path", async () => {
  const identify = vi.fn(() => ({ server: "whaleshark", tool: "show_message" }));
  const { peer, events, session } = await toolPeer({
    ...acpTest,
    tools: true,
    mcpTool: identify,
    modes: { "full-access": "accept-edits" },
  });
  peer.onOutput(grant("permission"));
  await settle(() => expect(events.some((e) => e.type === "request")).toBe(true));
  expect(identify).not.toHaveBeenCalled();
  peer.onExit({ code: 0, signal: null });
  await session.close();
});

test("held letters end in their own message and late text stays out of the next turn", async () => {
  const { peer, events, session } = await toolPeer();
  const message = (id: string, text: string) =>
    chunk(text).replace('"content":', '"messageId":"' + id + '","content":');
  const end = (id: number) => response(id, { stopReason: "end_turn" });
  peer.onOutput(message("one", "work") + message("two", "done") + end(2));
  await settle(() => expect(events.at(-1)?.type).toBe("turn-ended"));
  peer.onOutput(message("one", "late work"));
  await session.startTurn("second", []);
  peer.onOutput(message("one", "next") + end(4));
  await settle(() => expect(events.filter((e) => e.type === "turn-ended")).toHaveLength(2));
  const text = events.flatMap((e) =>
    e.type === "item-added" && e.content.kind === "agent"
      ? [e.content.text]
      : e.type === "text-appended"
        ? [e.text]
        : [],
  );
  expect(text.join("")).toBe("workdonenext");
  peer.onExit({ code: 0, signal: null });
  await session.close();
});

test.each([grok, copilot])(
  "$name grants calls only after this opening proves its policy",
  async (hooks) => {
    const endpoint = await ToolsEndpoint.open({ version: "1", log: vi.fn() });
    const addNotice = vi.fn();
    const service = endpoint.serve({
      clock: systemSessionClock,
      catalogue: catalogueOf(firstTools()),
      sessions: () => ({
        addNotice,
        turnRunning: vi.fn(),
        setHold: vi.fn(),
        askForApproval: vi.fn(),
        askForSecret: vi.fn(),
        findPage: vi.fn(),
        readPage: vi.fn(),
        showPage: vi.fn(),
        offerBuild: vi.fn(),
        showProof: vi.fn(),
      }),
    });
    let previous: { peer: AgentProcessOptions; proof: string; tools: AdapterTools } | undefined;
    try {
      for (const [method, verdict] of [
        ["session/new", "accept"],
        ["session/resume", "stale"],
        ["session/load", "wrong"],
        ["session/new", "late"],
        ["session/resume", "missing"],
        ["session/load", "other"],
        ["session/load", "accept"],
        ["session/resume", "accept"],
      ] as const) {
        const { tools } = service.grant("order", undefined, true);
        const clock = new TestClock();
        let peer!: AgentProcessOptions;
        let opening: Message | undefined;
        const prompts = vi.fn();
        const run = await openWith(
          hooks,
          (options) => {
            peer = options;
            return {
              ...answeringProcess(options),
              write(text: string, written: AgentWriteCallback) {
                written("written");
                const msg = JSON.parse(text) as Message;
                if (msg.method === "initialize")
                  setImmediate(() =>
                    options.onOutput(
                      response(msg.id, {
                        protocolVersion: 1,
                        authMethods: [{ id: "cached_token" }],
                        _meta: { defaultAuthMethodId: "cached_token" },
                        agentCapabilities: {
                          _meta: { "x.ai/hooks": {} },
                          loadSession: true,
                          sessionCapabilities: method === "session/load" ? {} : { resume: {} },
                          mcpCapabilities: { http: true },
                        },
                      }),
                    ),
                  );
                if (msg.method === method) opening = msg;
                if (msg.method === "session/prompt") prompts();
              },
            };
          },
          clock,
          method === "session/new" ? undefined : "a1",
          tools,
        );
        const started = Promise.resolve(run.session.startTurn("hello", [])).then(
          () => true,
          () => false,
        );
        await settle(() => expect(opening).toBeDefined());
        const { params, id } = opening!;
        expect(params.mcpServers).toEqual([
          {
            name: expect.stringMatching(/^whaleshark[0-9a-f]{20}$/u),
            type: "http",
            url: tools.url,
            headers: [{ name: "Authorization", value: "Bearer " + tools.token }],
          },
        ]);
        const client = await new FakeTools(tools).client();
        addNotice.mockClear();
        const call = () => client.callTool({ name: "show_message", arguments: { text: "Hello" } });
        expect((await client.listTools()).tools.length).toBeGreaterThan(0);
        await expect(call()).rejects.toMatchObject({ code: 403 });
        expect(prompts).not.toHaveBeenCalled();
        expect(addNotice).not.toHaveBeenCalled();
        const proof = () => {
          if (hooks === copilot)
            return response(id, {
              sessionId: verdict === "other" ? "other" : "a1",
              ...copilotSettings(verdict === "wrong" ? "missing" : "off"),
            });
          const meta = params._meta as {
            "x.ai/hooks": { SessionStart: [{ hookCallbackIds: [string] }] };
          };
          return line({
            method: "_x.ai/hooks/event",
            params: {
              sessionId: verdict === "other" ? "other" : "a1",
              hookEventName: "session_start",
              hookCallbackId: meta["x.ai/hooks"].SessionStart[0].hookCallbackIds[0],
              permissionMode: verdict === "wrong" ? "auto" : "bypassPermissions",
            },
          });
        };
        if (hooks === grok)
          peer.onOutput(response(id, { sessionId: "a1", ...modeState("default") }));
        if (verdict === "late") clock.time += requestMs + 1;
        if (verdict === "stale") {
          const old = previous!;
          old.peer.onOutput(old.proof);
          expect(old.tools.activate?.()).toBe(false);
          await expect(call()).rejects.toMatchObject({ code: 403 });
          if (hooks === grok) peer.onOutput(old.proof);
          else clock.advance(requestMs + 1);
        } else if (verdict === "missing") clock.advance(requestMs + 1);
        else peer.onOutput(proof());
        expect(await started).toBe(verdict === "accept");
        if (verdict === "accept") {
          previous = { peer, proof: proof(), tools };
          expect(prompts).toHaveBeenCalledOnce();
          await expect(call()).resolves.toMatchObject({
            content: [{ type: "text", text: "Shown." }],
          });
          expect(addNotice.mock.calls).toEqual([["order", "Hello"]]);
        } else {
          peer.onOutput(proof());
          expect(prompts).not.toHaveBeenCalled();
          expect(tools.activate?.()).toBe(false);
          await expect(call()).rejects.toThrow();
          expect(addNotice).not.toHaveBeenCalled();
        }
        await run.session.close();
        await client.close();
      }
    } finally {
      await endpoint.stop();
    }
  },
);
