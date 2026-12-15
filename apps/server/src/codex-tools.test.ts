import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, vi } from "vite-plus/test";
import type { AdapterEvent, AdapterTools } from "./adapter.ts";
import { codexAdapter } from "./codex.ts";
import { CodexTools, toolsUnavailable } from "./codex-tools.ts";
import { CodexRpc, type Fields } from "./codex-rpc.ts";
import { GivenSecrets } from "./given-secrets.ts";
import { CodexOutput } from "./codex-output.ts";
import { ToolsEndpoint } from "./tools/endpoint.ts";
import { catalogueOf } from "./tools/find-tools.ts";
import { firstTools } from "./tools/first-tools.ts";
import { TestClock } from "./test-sessions.ts";
import { folder, home, root, useSessionServers } from "./test-session-server.ts";
import { codexStandIn, codexStandInVersion } from "./test-setups.ts";

useSessionServers();

function grant(): AdapterTools {
  return {
    token: randomBytes(32).toString("base64url"),
    url: "http://127.0.0.1:1/mcp",
    servers: [],
    preAllowed: ["show_message"],
    release: vi.fn(),
  };
}

function fixture(access = grant()) {
  const clock = new TestClock();
  const raw: string[] = [];
  const sent: string[] = [];
  const warnings: string[] = [];

  const tools = new CodexTools(access, (text) => warnings.push(text));
  const output = new CodexOutput(access.token);
  const notifications: unknown[] = [];
  const rpc = new CodexRpc({
    clock,
    write: (line) => sent.push(line),
    unreadBytes: () => 0,
    rawLog: (line) => raw.push(line),
    scrub: (line) => output.scrub(line),
    drop() {},
    onNotification: (method, p) => {
      if (method === "mcpServer/startupStatus/updated") tools.notification(p);
      else notifications.push(p);
    },
  });
  const push = (message: unknown) => rpc.push(JSON.stringify(message) + "\n");
  const reply = (result: unknown, id = sent.length) => push({ id, result });
  const config = (answer: unknown = { config: { mcp_servers: { other: {} } }, layers: [] }) => {
    const promise = tools.config(rpc, folder);
    reply(answer);
    return promise;
  };
  const thread = "a".repeat(128);
  const notify = (status: string, params: Fields = {}) =>
    push({
      method: "mcpServer/startupStatus/updated",
      params: { threadId: thread, name: "whaleshark", status, ...params },
    });
  return {
    clock,
    raw,
    sent,
    tools,
    access,
    warnings,
    output,
    rpc,
    reply,
    config,
    thread,
    notify,
    notifications,
    push,
  };
}

test.each(["thread/start", "thread/resume"])(
  "%s has a bearer only on stdin, with allowances confined to the added server",
  async (method) => {
    const { config, rpc, raw, sent, access, reply } = fixture();
    const settings = await config();
    const request = rpc.request(method, { config: settings }, 30000);
    reply({});
    await request;
    expect(sent[1].includes("Bearer " + access.token)).toBe(true);
    expect(raw.join("").includes(access.token)).toBe(false);
    expect(JSON.parse(raw.at(-2)!.slice(6))).toMatchObject({
      method,
      params: {
        config: {
          mcp_servers: {
            whaleshark: {
              url: access.url,
              http_headers: { Authorization: "Bearer [token]" },
              startup_timeout_sec: 30,
              tool_timeout_sec: 86400,
            },
          },
        },
      },
    });
    expect(settings?.mcp_servers.whaleshark.tools).toEqual({
      show_message: { approval_mode: "approve" },
    });
    expect(Object.keys(settings!.mcp_servers)).toEqual(["whaleshark"]);
  },
);

test.each([
  null,
  {},
  { config: {}, layers: null },
  { config: { mcp_servers: { ｗｈａｌｅｓｈａｒｋ: {} } }, layers: [] },
  { config: {}, layers: [null] },
  { config: { mcp_servers: [] }, layers: [] },
  { config: { mcp_servers: { bad: null } }, layers: [] },
  { config: { plugins: { one: { mcp_servers: { whaleshark: {} } } } }, layers: [] },
  { config: {}, layers: [{ config: { mcp_servers: { " WhaleShark ": {} } } }] },
  { config: { mcp_servers: { whaleshark: {} } }, layers: [] },
])("a clash or unreadable configuration gives no header %#", async (answer) => {
  const { config, access, warnings } = fixture();
  expect(await config(answer)).toBeUndefined();
  expect(access.release).toHaveBeenCalledOnce();
  expect(warnings).toHaveLength(1);
});

test.each(["failed", "cancelled", "ready"])(
  "the last early %s for a 128-character thread is used, unrelated updates ignored",
  async (status) => {
    const { tools, config, notify, thread, clock, rpc, sent, access } = fixture();
    await config();
    notify("starting");
    notify(status);
    notify("failed", { threadId: thread + "x" });
    notify("failed", { name: "other" });
    await tools.check(thread, rpc, clock);
    expect(sent).toHaveLength(1);
    expect(access.release).toHaveBeenCalledTimes(status === "ready" ? 0 : 1);
    notify("failed", { threadId: "unrelated" });
    notify("failed");
    notify("ready");
    expect(access.release).toHaveBeenCalledOnce();
  },
);

test.each([
  {},
  { data: [{ name: "other", runtimeStatus: "connected" }] },
  ...[
    {},
    { httpUrl: "http://127.0.0.1:2/mcp", runtimeStatus: "connected" },
    { threadId: "other", runtimeStatus: "connected" },
    { environmentId: "other", runtimeStatus: "connected" },
    { runtimeStatus: "authenticationRequired" },
    { runtimeStatus: "connected", failureReason: "reauthenticationRequired" },
    { runtimeStatus: "connected", authStatus: "notLoggedIn" },
    { runtimeStatus: "cancelled" },
    { runtimeStatus: "failed" },
  ].map((entry) => ({ data: [{ name: "whaleshark", ...entry }] })),
])("status requires the right connected endpoint %#", async (result) => {
  const { config, tools, thread, clock, rpc, notify, reply, warnings, access } = fixture();
  await config();
  notify("ready", { threadId: "old" });
  const checked = tools.check(thread, rpc, clock);
  reply(result);
  await checked;
  notify("ready");
  expect(warnings).toEqual([toolsUnavailable]);
  expect(access.release).toHaveBeenCalledOnce();
});

test.each(["notification", "list", "timeout"])(
  "one 30 second deadline, resolved by %s",
  async (source) => {
    const { config, tools, thread, clock, rpc, notify, reply, access, sent, raw } = fixture();
    await config();
    notify("starting");
    const checked = tools.check(thread, rpc, clock);
    expect(JSON.parse(sent[1])).toMatchObject({
      method: "mcpServerStatus/list",
      params: { threadId: thread, serverName: "whaleshark" },
    });
    clock.advance(29999);
    expect(access.release).not.toHaveBeenCalled();
    const entry = {
      name: "whaleshark",
      runtimeStatus: "connected",
      httpUrl: access.url,
      tools: { private: true },
    };
    if (source === "list") reply({ data: [entry] });
    else {
      reply({ data: [{ ...entry, runtimeStatus: "starting" }] });
      if (source === "notification") notify("ready");
      else clock.advance(1);
    }
    await checked;
    notify("ready");
    expect(clock.pending).toBe(0);
    expect(access.release).toHaveBeenCalledTimes(source === "timeout" ? 1 : 0);
    expect(raw.join("")).not.toContain("private");
  },
);

test("late and failed configuration and status replies never log their contents", async () => {
  const { clock, rpc, push, raw } = fixture();
  for (const method of ["config/read", "mcpServerStatus/list"]) {
    const request = rpc.request(method, {}, 30);
    clock.advance(30);
    await expect(request).rejects.toThrow();
    for (const id of [1, 2]) {
      push({ id, error: { message: "private", code: -1 } });
      push({ id, result: { private: true } });
    }
  }
  expect(raw.join("")).not.toContain("private");
});

test("decoded keys, requests, errors and broken lines are scrubbed before forwarding", async () => {
  const { rpc, push, raw, access, notifications, output } = fixture();
  const { token } = access;
  const escaped = Array.from(token, (c) => "\\u00" + c.charCodeAt(0).toString(16)).join("");
  rpc.push('{"method":"echo","params":{"' + escaped + '":"' + escaped + '"}}\n');
  rpc.push("broken " + escaped + "\n");
  expect(output.scrub(escaped) === "[secret]").toBe(true);
  expect(output.scrub(JSON.stringify(escaped)) === "[secret]").toBe(true);
  expect(output.scrub("unrelated \\u0041")).toBe("unrelated \\u0041");
  push({ method: "item/commandExecution/requestApproval", id: token, params: { command: token } });
  const result = rpc.request("turn/start", {}, 30);
  push({ id: 1, error: { code: -1, message: token + " rejected" } });
  await expect(result).rejects.toThrow("[secret] rejected");
  expect(notifications).toEqual([{ "[secret]": "[secret]" }]);
  for (const value of [token, escaped]) expect(raw.join("").includes(value)).toBe(false);
});

test("each of 1,000 simultaneous streams withholds 42 characters until the next piece", () => {
  const { access, output } = fixture();
  const events: AdapterEvent[] = [];
  const send = (key: number, text: string) =>
    output.report({ type: "text-appended", key: String(key), text }, (e) => events.push(e));
  for (let i = 0; i <= 1000; i++) send(i, access.token.slice(0, 42));
  expect(events.length).toBe(0);
  for (let i = 0; i < 1000; i++) send(i, access.token.slice(42));
  expect(events.length).toBe(1000);
  send(1000, access.token.slice(42) + ".");
  const overflow = events.pop();
  expect(overflow?.type === "text-appended" && overflow.text === access.token.slice(42) + ".").toBe(
    true,
  );
  expect(events.every((e) => e.type === "text-appended" && e.text === "[secret]")).toBe(true);
});

async function open(mode?: string, reference?: string, access: AdapterTools = grant()) {
  const state = join(home, ".codex-stand-in");
  mkdirSync(state, { recursive: true });
  if (mode) writeFileSync(join(state, "start"), mode);
  const clock = new TestClock();
  const events: AdapterEvent[] = [];
  const raw: string[] = [];
  const log: string[] = [];
  let end!: () => void;
  const ended = new Promise<void>((resolve) => {
    end = resolve;
  });
  const adapter = codexAdapter({ locate: () => codexStandIn(codexStandInVersion), clock });
  const session = await adapter.open({
    sessionId: "test",
    folder,
    env: { HOME: home },
    mode: "ask",
    trusted: true,
    model: null,
    thinkingLevel: null,
    reference,
    tools: access,
    processes: { add() {}, remove() {} },
    report: (event) => {
      events.push(event);
      if (event.type === "turn-ended") end();
    },
    rawLog: (line) => raw.push(line),
    drop() {},
    log: (line) => log.push(line),
  });
  const wait = async (condition: () => boolean) =>
    vi.waitFor(() => expect(condition()).toBe(true), { timeout: 10000 });
  const done = () => ended;
  return { session, clock, events, raw, log, access, wait, done };
}

test.each(["stop", "close", "timeout", "compact"])(
  "a silent startup gates the turn until %s",
  async (action) => {
    const { session, clock, access, raw, log, events, wait, done } = await open("mcp-never");
    try {
      if (action === "compact") await session.compact!();
      else await session.startTurn("history", []);
      await wait(() => raw.some((line) => line.includes("mcpServerStatus/list")));
      clock.advance(29999);
      const started = () =>
        raw.some((line) => line.includes("turn/start") || line.includes("thread/compact/start"));
      expect(started()).toBe(false);
      if (action === "stop") {
        session.interrupt();
        await wait(() => events.some((e) => e.type === "exited"));
      } else if (action === "close") await session.close();
      else {
        clock.advance(1);
        await done();
        expect(access.release).toHaveBeenCalledOnce();
        expect(log.filter((line) => line === toolsUnavailable)).toHaveLength(1);
        expect(events).toContainEqual({ type: "turn-ended", outcome: "done" });
      }
      expect(started()).toBe(action === "timeout" || action === "compact");
    } finally {
      await session.close();
    }
  },
);

test("the stand-in reads a fresh header on resume, never on the ephemeral lookup", async () => {
  let reference: string | undefined;
  for (const method of ["thread/start", "thread/resume"]) {
    const { session, events, access, raw, done } = await open(undefined, reference);
    try {
      await session.startTurn("mcp-info", []);
      await done();
      expect(JSON.stringify(events)).toContain(
        createHash("sha256").update(access.token).digest("hex"),
      );
      const headers = raw.filter((line) => line.includes("Bearer [token]"));
      expect(headers).toHaveLength(1);
      expect(headers[0]).toContain(method);
      if (reference) {
        const lookups = raw.filter(
          (line) => line.startsWith("sent: ") && line.includes('"method":"thread/start"'),
        );
        expect(lookups).toHaveLength(1);
        const { params } = JSON.parse(lookups[0].slice(6));
        expect(params.ephemeral).toBe(true);
        expect(params.config).not.toHaveProperty("mcp_servers");
      }
      reference = events.find((e) => e.type === "reference")!.reference;
    } finally {
      await session.close();
    }
  }
});

test("echoes never reach intermediate messages, commands, stderr, arguments or files", async () => {
  const { session, access, events, raw, log, done } = await open();
  try {
    await session.startTurn("mcp-echo", []);
    await done();
  } finally {
    await session.close();
  }
  const check = (text: string | Buffer) => {
    for (const piece of [access.token.slice(0, 17), access.token.slice(17)])
      expect(text.includes(piece)).toBe(false);
  };
  check(JSON.stringify([events, raw, log]));
  expect(raw).toContain("stderr: [secret]");
  expect(
    events
      .filter((e) => e.type === "text-appended")
      .map((e) => e.text)
      .join(""),
  ).toBe("hello [secret].[secret]");
  for (const entry of readdirSync(root, { recursive: true, withFileTypes: true }))
    if (entry.isFile()) check(readFileSync(join(entry.parentPath, entry.name)));
});

test("only selected servers are confirmed, with no allowance for a relay's show_message", async () => {
  const confirmServers = vi.fn();
  const offered = Array.from({ length: 51 }, (_, i) => ({
    name: "server" + i,
    url: "http://127.0.0.1:1/mcp/s/" + i,
  }));
  const { config, tools, clock, thread, rpc, notify, warnings, access } = fixture({
    ...grant(),
    servers: offered,
    confirmServers,
  });
  const settings = await config();
  const servers: Record<string, Fields> = settings!.mcp_servers;
  expect(Object.keys(servers)).toHaveLength(51);
  const names = offered.slice(0, 50).map((s) => s.name);
  expect(confirmServers).toHaveBeenCalledWith(names);
  for (const name of names) {
    expect(Object.keys(servers[name]).sort()).toEqual(["http_headers", "url"]);
    expect(JSON.stringify(servers[name]).includes("Bearer " + access.token)).toBe(true);
    notify("ready", { name });
  }
  notify("ready");
  await tools.check(thread, rpc, clock);
  expect(clock.pending).toBe(0);
  notify("failed", { name: "server49" });
  notify("ready", { name: "server49" });
  expect(confirmServers).toHaveBeenLastCalledWith(names.slice(0, 49));
  expect(warnings).toHaveLength(1);
  expect(access.release).not.toHaveBeenCalled();
  tools.end();
  expect(confirmServers).toHaveBeenLastCalledWith([]);
});

test("loss of output ends a silent handover without a late turn", async () => {
  const { session, wait, raw, events, clock } = await open("mcp-output-end");
  try {
    await session.startTurn("history", []);
    await wait(() => events.some((e) => e.type === "exited"));
    expect(raw.some((line) => line.includes("mcpServerStatus/list"))).toBe(true);
    expect(raw.some((line) => line.includes("turn/start"))).toBe(false);
    expect(clock.pending).toBe(0);
  } finally {
    await session.close();
  }
});

test("a late failure revokes access on the endpoint while a simultaneous grant and its replacement stay live", async () => {
  const endpoint = await ToolsEndpoint.open({ version: "1", log() {} });
  try {
    const service = endpoint.serve({
      clock: new TestClock(),
      catalogue: catalogueOf(firstTools()),
      sessions: () => {
        throw new Error("No tool call expected");
      },
    });
    const first = service.grant("one");
    const neighbour = service.grant("two");
    const status = async ({ url, token }: AdapterTools) =>
      (await fetch(url, { method: "POST", headers: { Authorization: "Bearer " + token } })).status;
    const { session, done } = await open(undefined, undefined, first.tools);
    try {
      expect(await status(first.tools)).toBe(415);
      await session.startTurn("mcp-late", []);
      await done();
      expect(await status(first.tools)).toBe(401);
      expect(await status(neighbour.tools)).toBe(415);
      const fresh = service.grant("two");
      expect(await status(neighbour.tools)).toBe(401);
      expect(await status(fresh.tools)).toBe(415);
    } finally {
      await session.close();
    }
  } finally {
    await endpoint.stop();
  }
});

test("a stalled relay cannot stretch the shared deadline or revoke ready servers", async () => {
  const servers = Array.from({ length: 50 }, (_, i) => ({
    name: "r" + i,
    url: "http://127.0.0.1:1/mcp/s/" + i,
  }));
  const confirmServers = vi.fn();
  const { tools, config, clock, notify, thread, rpc, access, sent, reply } = fixture({
    ...grant(),
    servers,
    confirmServers,
  });
  await config();
  notify("ready");
  const checked = tools.check(thread, rpc, clock);
  expect(sent).toHaveLength(9);
  clock.advance(29999);
  reply({ data: [{ name: "r0", runtimeStatus: "starting" }] }, 2);
  await vi.waitFor(() => expect(sent).toHaveLength(10));
  expect(JSON.parse(sent[9]).params.serverName).toBe("r8");
  notify("ready", { name: "r49" });
  clock.advance(1);
  await checked;
  expect(confirmServers).toHaveBeenLastCalledWith(["r49"]);
  expect(access.release).not.toHaveBeenCalled();
  expect(clock.pending).toBe(0);
});

test("a name used by an existing Codex namespace excludes just that relay", async () => {
  const confirmServers = vi.fn();
  const servers = ["work-notes", "worknotes", "work_notes"].map((name) => ({
    name,
    url: "http://127.0.0.1:1/mcp/s/" + name,
  }));
  const { config, warnings, access } = fixture({ ...grant(), servers, confirmServers });
  const settings = await config({ config: { mcp_servers: { "work.notes": {} } }, layers: [] });
  expect(Object.keys(settings!.mcp_servers)).toEqual(["whaleshark", "worknotes"]);
  expect(confirmServers).toHaveBeenCalledWith(["worknotes"]);
  expect(warnings).toHaveLength(2);
  expect(access.release).not.toHaveBeenCalled();
});

test("an endpoint mismatch on an outstanding status request withdraws a ready grant", async () => {
  const { config, tools, thread, clock, rpc, notify, reply, access } = fixture();
  await config();
  const checking = tools.check(thread, rpc, clock);
  notify("ready");
  await checking;
  reply({
    data: [{ name: "whaleshark", httpUrl: "http://127.0.0.1:2/mcp", runtimeStatus: "connected" }],
  });
  await vi.waitFor(() => expect(access.release).toHaveBeenCalledOnce());
});

test.each(
  [[], ["keep_working"], ["show_message", "find_tools", "keep_working"]].map((preAllowed) => ({
    preAllowed,
  })),
)("the exact set of allowances comes from the grant %#", async ({ preAllowed }) => {
  const { config, access } = fixture({ ...grant(), preAllowed });
  const settings = await config();
  const { http_headers, ...server } = settings!.mcp_servers.whaleshark;
  expect(Object.keys(http_headers)).toEqual(["Authorization"]);
  expect(http_headers.Authorization === "Bearer " + access.token).toBe(true);
  expect(server).toEqual({
    url: access.url,
    tool_timeout_sec: 86400,
    startup_timeout_sec: 30,
    tools: Object.fromEntries(preAllowed.map((name) => [name, { approval_mode: "approve" }])),
  });
});

test.each(["early", "outstanding"])("starting cannot displace readiness when %s", async (order) => {
  const { config, tools, notify, reply, thread, clock, rpc, access, warnings, sent } = fixture();
  await config();
  if (order === "early") {
    notify("ready");
    notify("starting", { threadId: "other" });
  }
  const checked = tools.check(thread, rpc, clock);
  if (order === "outstanding") {
    notify("starting");
    reply({ data: [{ name: "whaleshark", runtimeStatus: "connected" }] });
    await vi.waitFor(() => expect(clock.pending).toBe(0));
  }
  clock.advance(30000);
  await checked;
  expect(access.release).not.toHaveBeenCalled();
  expect(sent).toHaveLength(order === "early" ? 1 : 2);
  expect(warnings).toEqual([]);
});

test("response bodies with no id are never recorded", async () => {
  const { rpc, push, reply, raw } = fixture();
  const request = rpc.request("config/read", {}, 30);
  push({ result: { config: { private: true } } });
  push({ error: { message: "private" } });
  reply({});
  await request;
  expect(raw.join("")).not.toContain("private");
});

test.each(["mcp-refused", "mcp-header-refused"])(
  "%s withdraws the grant and retries start and resume once",
  async (mode) => {
    let reference: string | undefined;
    for (const method of ["thread/start", "thread/resume"]) {
      const { session, events, raw, access, log, done } = await open(mode, reference);
      try {
        await session.startTurn("history", []);
        await done();
        expect(access.release).toHaveBeenCalledOnce();
        expect(events).toContainEqual({ type: "turn-ended", outcome: "done" });
        expect(log.filter((line) => line === toolsUnavailable)).toHaveLength(1);
        expect(
          events.filter((e) => e.type === "item-added" && e.content.text === toolsUnavailable),
        ).toHaveLength(1);
        const attempts = raw.filter(
          (line) => line.startsWith("sent: ") && line.includes('"method":"' + method + '"'),
        );
        expect(attempts.map((line) => line.includes("mcp_servers"))).toEqual([true, false]);
        reference = events.find((e) => e.type === "reference")!.reference;
      } finally {
        await session.close();
      }
    }
  },
);

test.each(["mcp-unrelated", "mcp-twice-refused"])(
  "%s ends the turn with the conversation failure",
  async (mode) => {
    const { session, events, raw, access, log, done } = await open(mode);
    try {
      await session.startTurn("history", []);
      await done();
      const unrelated = mode === "mcp-unrelated";
      expect(JSON.stringify([events, raw, log]).includes("private configuration value")).toBe(
        false,
      );
      expect(events).toContainEqual({
        type: "turn-ended",
        outcome: "failed",
        error: unrelated ? "Invalid response from the MCP server during startup" : toolsUnavailable,
      });
      expect(access.release).toHaveBeenCalledTimes(unrelated ? 0 : 1);
      expect(log.filter((line) => line === toolsUnavailable)).toHaveLength(unrelated ? 0 : 1);
      expect(
        raw.filter((line) => line.startsWith("sent: ") && line.includes('"method":"thread/start"')),
      ).toHaveLength(unrelated ? 1 : 2);
    } finally {
      await session.close();
    }
  },
);

test("completed messages and escaped deltas withhold the header before publication", async () => {
  const { session, events, raw, access, log, done } = await open();
  try {
    await session.startTurn("mcp-pieces", []);
    await done();
  } finally {
    await session.close();
  }
  const escaped = Array.from(access.token, (c) => "\\u00" + c.charCodeAt(0).toString(16)).join("");
  for (const source of [JSON.stringify(events), raw.join(""), log.join("")]) {
    const text = source.replaceAll("\\\\", "\\");
    for (const part of [
      access.token.slice(0, 17),
      access.token.slice(17),
      escaped.slice(0, 96),
      escaped.slice(168),
    ])
      expect(text.includes(part)).toBe(false);
  }
  expect(
    events.filter((e) => e.type === "item-changed" && String(e.content.text).includes("[secret]")),
  ).toHaveLength(3);
});

test("a stream withholds partial escapes even within one Unicode code unit", () => {
  const { access, output } = fixture();
  const events: AdapterEvent[] = [];
  const escaped = Array.from(access.token, (c) => "\\u00" + c.charCodeAt(0).toString(16)).join("");
  for (const text of escaped)
    output.report({ type: "text-appended", key: "one", text }, (e) => events.push(e));
  expect(events.length).toBe(1);
  expect(events[0]).toEqual({ type: "text-appended", key: "one", text: "[secret]" });
});

test("final items with no deltas withhold a header across three messages", () => {
  const { access, output } = fixture();
  const events: AdapterEvent[] = [];
  let key = 0;
  const send = (text: string) =>
    output.report(
      {
        type: "item-added",
        key: String(++key),
        content: { kind: "agent", streaming: false, text },
      },
      (event) => events.push(event),
    );
  send("before " + access.token.slice(0, 8));
  send(access.token.slice(8, 39));
  expect(events.length).toBe(0);
  send(access.token.slice(39) + " after.");
  send(access.token);
  expect(
    events
      .map((e) => e.type === "item-added" && e.content.text)
      .every(
        (text, i) => text === ["before [secret]", "[secret]", "[secret] after.", "[secret]"][i],
      ),
  ).toBe(true);
  expect(events).toHaveLength(4);
});

test("ordinary text at a message boundary appears once on its own stream", () => {
  const { access, output } = fixture();
  const seen: AdapterEvent[] = [];
  const send = (e: AdapterEvent) => seen.push(e);
  const first = access.token.slice(0, 5);
  const second = access.token.slice(5, 12);
  output.report(
    { type: "item-changed", key: "a", content: { kind: "agent", text: first, streaming: false } },
    send,
  );
  output.report({ type: "text-appended", key: "b", text: second }, send);
  output.report({ type: "text-appended", key: "b", text: "." }, send);
  output.report(
    {
      type: "item-changed",
      key: "b",
      content: { kind: "agent", text: second + ".", streaming: false },
    },
    send,
  );
  expect(
    seen
      .filter((e) => e.type === "text-appended")
      .map((e) => e.text)
      .join("") ===
      second + ".",
  ).toBe(true);
  expect(
    seen
      .filter((e) => e.type === "item-changed")
      .map((e) => e.content.text)
      .join("") ===
      first + second + ".",
  ).toBe(true);
});

test("turn summaries omit repeated item bodies from the log", () => {
  const { push, raw, access } = fixture();
  const items = [
    { type: "agentMessage", text: access.token.slice(0, 17) },
    { type: "agentMessage", text: access.token.slice(17) },
  ];
  push({ method: "turn/completed", params: { turn: { id: "one", items } } });
  expect(raw.join("").includes(access.token.slice(0, 17))).toBe(false);
  expect(raw.join("").includes(access.token.slice(17))).toBe(false);
  expect(JSON.parse(raw[0])).toEqual({
    method: "turn/completed",
    params: { turn: { id: "one", items: [] } },
  });
});

test("the log keeps the steer receipt without the item's content", () => {
  const { push, raw } = fixture();
  const receipt = { type: "userMessage", id: "message", clientId: "steer" };
  const scope = { threadId: "thread", turnId: "turn" };
  for (const method of ["item/started", "item/completed"]) {
    push({ method, params: { ...scope, item: { ...receipt, content: [{ text: "unrecorded" }] } } });
    expect(JSON.parse(raw.at(-1)!)).toEqual({ method, params: { ...scope, item: receipt } });
  }
});

test.each([false, true])(
  "a held reply precedes the next tool when the suffix matches: %s",
  (matches) => {
    const token = "e" + "x".repeat(42);
    const output = new CodexOutput(token);
    const events: AdapterEvent[] = [];
    const send = (event: AdapterEvent) => events.push(event);
    const reply = {
      type: "item-added",
      key: "reply",
      content: { kind: "agent", streaming: false, text: "same" },
    } as const;
    const tool = {
      type: "item-added",
      key: "tool",
      content: { kind: "tool", status: "running", tool: { kind: "command", output: null } },
    } as const;
    output.report(reply, send);
    output.report(tool, send);
    expect(events).toEqual([
      { ...reply, content: { ...reply.content, streaming: true, text: "sam" } },
      tool,
    ]);
    output.report(
      {
        ...reply,
        key: "next",
        content: { ...reply.content, text: matches ? token.slice(1) + "." : "next." },
      },
      send,
    );
    expect(events[2]).toEqual({
      ...reply,
      type: "item-changed",
      content: { ...reply.content, text: matches ? "sam[secret]" : "same" },
    });
    expect(events[3]).toMatchObject({ content: { text: matches ? "[secret]." : "next." } });
  },
);

test.each([false, true])(
  "a command finishes before its output suffix resolves, match %s",
  (matches) => {
    const token = "o" + "x".repeat(42);
    const output = new CodexOutput(token);
    const events: AdapterEvent[] = [];
    const send = (event: AdapterEvent) => events.push(event);
    const tool = {
      kind: "command",
      command: "two",
      output: "two",
      outputTruncated: false,
      exitCode: 0,
    };
    const completed = {
      type: "item-changed",
      key: "two",
      content: { kind: "tool", status: "done", duration: 5, tool },
    } as const;
    output.report(completed, send);
    expect(events).toEqual([
      {
        ...completed,
        outputPending: true,
        content: { ...completed.content, tool: { ...tool, output: "tw" } },
      },
    ]);
    output.report(
      {
        type: "item-added",
        key: "next",
        content: {
          kind: "agent",
          streaming: false,
          text: matches ? token.slice(1) + "." : "next.",
        },
      },
      send,
    );
    expect(events[1]).toEqual({
      ...completed,
      content: { ...completed.content, tool: { ...tool, output: matches ? "tw[secret]" : "two" } },
    });
    expect(events[2]).toMatchObject({ content: { text: matches ? "[secret]." : "next." } });
  },
);

test.each([true, false])(
  "a large completion holds only the undecided bytes across items (matching %s)",
  (matching) => {
    const marker = "y-fixture-marker-012345678901234567890123456789";
    const output = new CodexOutput(marker);
    const events: AdapterEvent[] = [];
    const report = (key: string, text: string) =>
      output.report(
        { type: "item-added", key, content: { kind: "agent", streaming: false, text } },
        (event) => events.push(event),
      );
    const size = 8 * 1024 * 1024;
    report("a", "y".repeat(size));
    const first = events.shift();
    const sent = first?.type === "item-added" ? first.content.text : "";
    expect(size - Buffer.byteLength(String(sent))).toBe(1);
    expect(first).toMatchObject({ content: { streaming: true } });
    report("b", matching ? marker.slice(1) + "." : "y".repeat(size) + ".");
    expect(events[0]).toMatchObject({
      type: "item-changed",
      key: "a",
      appendText: true,
      content: { streaming: false, text: matching ? "[secret]" : "y" },
    });
    if (matching) expect(events[1]).toMatchObject({ content: { text: "[secret]." } });
  },
);

test("a decided boundary adds no held bytes to the next large message", () => {
  const output = new CodexOutput("y-fixture-marker-012345678901234567890123456789");
  const send = vi.fn();
  const report = (key: string, text: string) =>
    output.report(
      { type: "item-added", key, content: { kind: "agent", streaming: false, text } },
      send,
    );
  report("a", "before y");
  const scrub = vi.spyOn(GivenSecrets.prototype, "scrub");
  try {
    const size = 8 * 1024 * 1024;
    report("b", ".".repeat(size));
    expect(scrub.mock.calls.map(([text]) => Buffer.byteLength(text))).toEqual([size]);
    expect(send.mock.calls[0]?.[0]).toMatchObject({ key: "a", content: { text: "before y" } });
  } finally {
    scrub.mockRestore();
  }
});

test("ending without a turn end closes the published prefix and discards the undecided suffix", () => {
  const output = new CodexOutput("y-fixture-marker-012345678901234567890123456789");
  const events: AdapterEvent[] = [];
  const send = (event: AdapterEvent) => events.push(event);
  output.report(
    {
      type: "item-added",
      key: "a",
      content: { kind: "agent", streaming: false, text: "y".repeat(2 * 1024 * 1024) },
    },
    send,
  );
  expect(events[0]).toMatchObject({ key: "a", content: { streaming: true } });
  output.end(vi.fn(), send);
  expect(events[1]).toMatchObject({
    type: "item-changed",
    key: "a",
    appendText: true,
    content: { streaming: false, text: "" },
  });
  expect(events).toHaveLength(2);
});
