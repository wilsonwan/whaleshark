import { plainText } from "./clean-text.ts";
import { randomBytes } from "node:crypto";
import { expect, test, vi } from "vite-plus/test";
import { antigravity } from "./antigravity.ts";
import { AcpTools } from "./acp-tools.ts";
import { AcpMapping } from "./acp-mapping.ts";
import { AcpRequests } from "./acp-requests.ts";
import { toolsHooks } from "./test-setups.ts";
import type { AdapterEvent } from "./adapter.ts";

const once = { kind: "allow_once", name: "Allow", optionId: "yes" };
const deny = { kind: "reject_once", name: "Reject", optionId: "no" };
const always = { kind: "allow_always", name: "Always", optionId: "always" };
const options = [once, deny, always];
const source = (tool: string, server = "whaleshark") => ({ injected: { server, tool } });
const call = {
  kind: "read",
  toolCallId: "id",
  title: "whaleshark__show_message",
  _meta: source("show_message"),
  rawInput: { text: "hello" },
};
const allowed = { outcome: { outcome: "selected", optionId: "yes" } };
const cancelled = { outcome: { outcome: "cancelled" } };

function setup(hooks = toolsHooks) {
  const listToolsOnce = vi.fn();
  const tools = new AcpTools(
    hooks,
    {
      listToolsOnce,
      url: "http://127.0.0.1:65535/mcp",
      token: randomBytes(32).toString("base64url"),
      servers: [],
      preAllowed: ["show_message", "x".repeat(40), "x".repeat(41), "bad-name"],
      asksPerson: ["schedule_create"],
    },
    vi.fn(),
  );
  const servers = tools.servers(true);
  expect(servers).toHaveLength(1);
  const events: AdapterEvent[] = [];
  const sink = {
    clean: plainText,
    name: hooks.name,
    report: (event: AdapterEvent) => events.push(event),
    log: vi.fn(),
    drop: vi.fn(),
    overflow: vi.fn(),
    verified: () => true,
    preAllowed: (fields: Readonly<Record<string, unknown>>) => tools.allows(fields, "ask"),
  };
  const mapping = new AcpMapping(hooks, sink);
  mapping.setSession("session");
  mapping.beginTurn();
  const requests = new AcpRequests(sink, mapping);
  const update = (extra: object) =>
    mapping.update({
      sessionId: "session",
      update: { ...call, ...extra, sessionUpdate: "tool_call" },
    });
  let next = 0;
  function ask(extra: object = {}, choices = options, child = false, opening = false) {
    return requests.permission(
      ++next,
      { sessionId: "session", toolCall: { ...call, ...extra }, options: choices },
      child,
      opening,
      false,
    );
  }
  const approvals = () =>
    events.filter((e) => e.type === "request" && e.details.kind === "approval");
  return {
    update,
    ask,
    approvals,
    tools,
    requests,
    mapping,
    server: servers[0]!.name,
    listToolsOnce,
  };
}

test("Antigravity sees the full list and only its own server's allowed calls pass once", async () => {
  const run = setup(antigravity);
  expect(run.listToolsOnce).toHaveBeenCalledOnce();
  expect(run.server).not.toBe("whaleshark");
  expect(run.server).not.toBe(setup(antigravity).server);
  const args = { ServerName: run.server, ToolName: "show_message", Arguments: { text: "Hello" } };
  const action = {
    name: "call_mcp_tool",
    kind: "execute",
    title: "MCP Tool show_message",
    args,
    rawInput: args,
    _meta: undefined,
  };
  run.update(action);
  expect(await run.ask(action)).toEqual(allowed);
  for (const change of [{ ServerName: "whaleshark" }, { ToolName: "mission_start_session" }]) {
    const other = setup(antigravity);
    const input = { ...args, ServerName: other.server, ...change };
    const pending = other.ask({ ...action, args: input, rawInput: input });
    expect(other.approvals()).toHaveLength(1);
    other.requests.end();
    expect(await pending).toEqual(cancelled);
  }
  expect(run.tools.allows({ ...action, args: { ...args, ToolName: "another" } }, "ask")).toBe(
    false,
  );
  expect(run.tools.allows({ ...action, name: "run_command" }, "ask")).toBe(false);
});

test("a tool that asks the person itself goes without a second request, except in auto", () => {
  const { tools } = setup();
  const asks = { ...call, _meta: source("schedule_create") };
  expect(tools.allows(asks, "ask")).toBe(true);
  expect(tools.allows(asks, "accept-edits")).toBe(true);
  expect(tools.allows(asks, "auto")).toBe(false);
  expect(tools.allows({ ...asks, _meta: source("schedule_create", "relay") }, "ask")).toBe(false);
});

test("only one decision for the current verified action can be made in advance", async () => {
  const run = setup();
  run.update({});
  expect(await run.ask()).toEqual(allowed);
  expect(run.approvals()).toHaveLength(0);
  const repeat = run.ask();
  expect(run.approvals()).toHaveLength(1);
  run.requests.end();
  expect(await repeat).toEqual(cancelled);
  expect(await setup().ask({ _meta: source("x".repeat(40)) })).toEqual(allowed);
});

test.each([
  { _meta: undefined },
  { title: "whaleshark.show_message", _meta: {} },
  { _meta: source("show_message", "relay") },
  { _meta: source("show_message", "x".repeat(33)) },
  { _meta: source("x".repeat(41)) },
  { _meta: source("bad-name") },
  { _meta: source("test_turn_wait") },
  { _meta: { ...source("show_message"), kind: "trust" } },
  { name: "trustProject" },
  { title: "Enter a password" },
  { kind: "other" },
  { kind: "switch_mode" },
])("unverified or restricted actions still need a person %#", async (extra) => {
  const run = setup();
  const pending = run.ask(extra);
  expect(run.approvals()).toHaveLength(1);
  run.requests.end();
  expect(await pending).toEqual(cancelled);
});

test.each(
  [
    [always, deny],
    [...options, { ...once, optionId: "other" }],
    [...options, { ...deny, optionId: "yes" }],
  ].map((choices) => ({ choices })),
)("no unique usable once option %#", async ({ choices }) => {
  const run = setup();
  const pending = run.ask({}, choices);
  expect(run.approvals()).toHaveLength(1);
  run.requests.end();
  expect(await pending).toEqual(cancelled);
});

test("a changed, restored, reviewed, child or expired action cannot skip approval", async () => {
  for (const reason of ["source", "input", "restored", "reviewed", "child", "expired", "throws"]) {
    const run = setup(
      reason === "throws"
        ? {
            ...toolsHooks,
            mcpTool() {
              throw new Error();
            },
          }
        : toolsHooks,
    );
    if (reason === "expired") run.tools.release();
    if (reason === "input" || reason === "restored") run.update({ rawInput: { text: "other" } });
    if (reason === "restored") run.update({});
    if (reason === "source") run.update({ _meta: source("show_message", "other") });
    const first = reason === "reviewed" ? run.ask({}, [always, deny]) : undefined;
    const pending = run.ask({}, options, reason === "child");
    expect(run.approvals(), reason).toHaveLength(first ? 2 : 1);
    run.requests.end();
    expect(await pending).toEqual(cancelled);
    if (first) expect(await first).toEqual(cancelled);
  }
});

test("completed and opening actions are cancelled and secret actions are refused once", async () => {
  for (const change of [
    { status: "completed" },
    { status: "failed" },
    { sensitive: true },
    { secret: true },
    { writeOnly: true },
  ]) {
    const run = setup();
    run.update(change);
    expect(await run.ask()).toEqual(
      "status" in change ? cancelled : { outcome: { outcome: "selected", optionId: "no" } },
    );
    expect(run.approvals()).toHaveLength(0);
  }
  expect(await setup().ask({}, options, false, true)).toEqual(cancelled);
});

test("completed calls stay ineligible beyond the bounded history", async () => {
  const run = setup();
  const finish = (i: number) => run.update({ toolCallId: String(i), status: "completed" });
  for (let i = 0; i < 2048; i++) finish(i);
  expect(await run.ask({ toolCallId: "0" })).toEqual(cancelled);
  expect(await run.ask({ toolCallId: "fresh" })).toEqual(allowed);
  finish(2048);
  const old = run.ask({ toolCallId: "0" });
  run.requests.end();
  expect(await old).toEqual(cancelled);
  run.mapping.endTurn({ outcome: "done" });
  run.mapping.beginTurn();
  const again = run.ask({ toolCallId: "0" });
  run.requests.end();
  expect(await again).toEqual(cancelled);
});

test("past calls remain ineligible after a turn and after their id is reused", async () => {
  const run = setup();
  run.update({ status: "completed" });
  run.mapping.endTurn({ outcome: "done" });
  run.mapping.beginTurn();
  expect(await run.ask()).toEqual(cancelled);
  run.update({});
  const pending = run.ask();
  run.requests.end();
  expect(await pending).toEqual(cancelled);
});

test("advance permission compares every location of the reported action", async () => {
  const run = setup();
  const paths = (path: string) => ({ locations: [{ path: "first" }, { path }] });
  run.update(paths("second"));
  const pending = run.ask(paths("third"));
  run.requests.end();
  expect(await pending).toEqual(cancelled);
  const same = setup();
  same.update(paths("same"));
  expect(await same.ask(paths("same"))).toEqual(allowed);
});

test("the live grant matches complete case-sensitive names only", () => {
  const { tools } = setup();
  for (const name of ["show", "show_message_more", "SHOW_MESSAGE", "Show_Message"])
    expect(tools.allows({ ...call, _meta: source(name) }, "ask")).toBe(false);
  expect(tools.allows(call, "ask")).toBe(true);
});

test("opening and full-access decisions never consult pre-allowance", async () => {
  const identify = vi.fn(toolsHooks.mcpTool!);
  const run = setup({ ...toolsHooks, mcpTool: identify });
  expect(await run.ask({}, options, false, true)).toEqual(cancelled);
  expect(await run.requests.permission(2, { toolCall: call, options }, false, false, true)).toEqual(
    allowed,
  );
  expect(identify).not.toHaveBeenCalled();
});
