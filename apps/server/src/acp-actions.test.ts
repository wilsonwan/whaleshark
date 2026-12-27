import { createHash } from "node:crypto";
import { plainText } from "./clean-text.ts";
import { expect, test, vi } from "vite-plus/test";
import type { AdapterEvent } from "./adapter.ts";
import { AcpMapping, maxToolCalls } from "./acp-mapping.ts";
import { AcpRequests } from "./acp-requests.ts";
import { antigravity } from "./antigravity.ts";
import { copilot } from "./copilot.ts";

const options = [
  { kind: "allow_once", optionId: "yes", name: "Allow" },
  { kind: "reject_once", optionId: "no", name: "Deny" },
];
const command = (text: string) => ({ kind: "execute", rawInput: { command: text } });
const edit = (path: string) => ({
  kind: "edit",
  rawInput: { path },
  content: [{ type: "diff", path, newText: "before" }],
});

function running(hooks = antigravity, advance = false) {
  const events: AdapterEvent[] = [];
  const sink = {
    clean: plainText,
    name: hooks.name,
    report: (event: AdapterEvent) => events.push(event),
    drop: vi.fn(),
    log: vi.fn(),
    verified: () => true,
    overflow: vi.fn(),
  };
  const mapping = new AcpMapping(hooks, sink);
  const requests = new AcpRequests(sink, mapping);
  mapping.setSession("parent");
  mapping.beginTurn();
  requests.child("child");
  const update = (fields: object, sessionId = "parent") =>
    mapping.update(
      {
        sessionId,
        update: { sessionUpdate: "tool_call_update", toolCallId: "id", ...fields },
      },
      requests.hasChild(sessionId),
    );
  const ask = (fields: object = {}, sessionId = "parent") => {
    const reply = requests.permission(
      1,
      { sessionId, toolCall: { toolCallId: "id", ...fields }, options },
      requests.hasChild(sessionId),
      false,
      advance,
    );
    const item = events.findLast((event) => event.type === "request");
    return { reply, item };
  };
  return { update, ask, requests, mapping, events, sink };
}

test.each([
  [{ command: "echo", args: ["next"] }, "echo next"],
  [{ command: "echo", args: ["one two", ""] }, "echo 'one two' ''"],
  [{ command: ["echo", "one two", "isn't"] }, "echo 'one two' 'isn'\\''t'"],
  [{ CommandLine: "echo", args: ["next"] }, "echo next"],
  [{ command: "echo first\r\necho second" }, "echo first\r\necho second"],
])("the approval shows the whole command in %o", async (rawInput, expected) => {
  const { ask, requests } = running();
  const { item, reply } = ask({ kind: "execute", title: "Run", rawInput });
  expect(item?.details).toMatchObject({ subject: { kind: "command", command: expected } });
  requests.answer(item!.key, { kind: "approval", choice: "0" });
  expect(await reply).toMatchObject({ outcome: { optionId: "yes" } });
});

test.each([
  { kind: "execute", rawInput: { command: "echo", args: [1] } },
  { kind: "execute", rawInput: { command: "echo", args: "next" } },
  { kind: "execute", rawInput: { command: "echo", args: ["x".repeat(65536)] } },
])("unreadable arguments never leave just the command on show", async (fields) => {
  const { ask, sink } = running();
  const { item, reply } = ask(fields);
  expect(item).toBeUndefined();
  expect(sink.log).toHaveBeenCalledOnce();
  expect(await reply).toMatchObject({ outcome: { outcome: "selected", optionId: "no" } });
});

test.each([{ rawInput: { path: "new" } }, { locations: [{ path: "new" }] }])(
  "a changed edit target cannot be approved with the previous diff",
  async (fields) => {
    const { ask, update, events } = running();
    update(edit("old"));
    const { item, reply } = ask(fields);
    expect(item).toBeUndefined();
    expect(events.at(-1)).toMatchObject({ type: "item-added", content: { kind: "notice" } });
    expect(await reply).toMatchObject({ outcome: { outcome: "selected", optionId: "no" } });
  },
);

test("a replacement diff shows the current path, marking hidden characters only in the approval", () => {
  const { ask, update, events, requests } = running();
  const path = "dir/\u202Eexample\u200B.txt";
  update(edit("old"));
  update(edit(path));
  const { item } = ask();
  expect(item?.details).toMatchObject({
    subject: { kind: "edit", changes: [{ path: "dir/[U+202E]example[U+200B].txt" }] },
  });
  expect(events.find((e) => e.type === "item-changed")).toMatchObject({
    content: { tool: { changes: [{ path }] } },
  });
  requests.end();
});

test("a partial child permission uses only the verified child's action and never adds a tool to the parent", async () => {
  const { ask, update, events, requests, mapping } = running();
  update(command("echo parent"));
  update(command("echo child"), "child");
  update(command("echo unrelated"), "foreign");
  const { item, reply } = ask({ title: "Run", kind: "execute" }, "child");
  expect(item?.details).toMatchObject({
    reason: "From a subagent.",
    subject: { kind: "command", command: "echo child" },
  });
  update({ status: "completed" });
  requests.answer(item!.key, { kind: "approval", choice: "0" });
  expect(await reply).toMatchObject({ outcome: { optionId: "yes" } });
  mapping.endTurn({ outcome: "done" });
  expect(events.filter((e) => e.type === "item-added")).toHaveLength(1);
  expect(JSON.stringify(events.filter((e) => e.type !== "request"))).not.toContain("echo child");
});

test.each([{ status: "completed" }, { status: "failed" }, command("pwd")])(
  "a child action changed after the request gets no grant for %o",
  async (fields) => {
    const { ask, update, requests } = running();
    const { item, reply } = ask(command("ls"), "child");
    update(fields, "child");
    requests.answer(item!.key, { kind: "approval", choice: "0" });
    expect(await reply).toMatchObject({ outcome: { outcome: "cancelled" } });
  },
);

test("an edit which changed and changed back has a new decision", async () => {
  const { ask, update, requests } = running();
  const { item, reply } = ask(edit("a"));
  update(edit("b"));
  update(edit("a"));
  requests.answer(item!.key, { kind: "approval", choice: "0" });
  expect(await reply).toMatchObject({ outcome: { outcome: "cancelled" } });
});

test.each([
  [{ _meta: { kind: "trust" } }, { kind: "trust" }],
  [{ _meta: { type: "workspaceTrust" } }, { type: "workspaceTrust" }],
  [{ _meta: { secret: true } }, { secret: true }],
  [{ _meta: { sensitive: true } }, { sensitive: true }],
  [{ _meta: { writeOnly: true } }, { writeOnly: true }],
  [{ secret: true }, { secret: true }],
  [{ sensitive: true }, { sensitive: true }],
  [{ writeOnly: true }, { writeOnly: true }],
  [{ kind: "newAction" }, { kind: "newAction" }],
  [{ _meta: { kind: "x".repeat(256) } }, { kind: "x".repeat(256) }],
  [{ _meta: { type: "x".repeat(257) } }, { type: "(unknown)" }],
])("the permission keeps the original tool's classification for %o", (fields, meta) => {
  const { mapping, update } = running();
  update({ title: "Run", ...fields });
  update({ status: "in_progress" });
  const digest =
    "_meta" in fields
      ? { _meta: createHash("sha256").update(JSON.stringify(fields._meta)).digest("hex") }
      : {};
  expect(mapping.permission({ toolCallId: "id" }, false)?.meta).toEqual({ ...meta, ...digest });
});

test("a conflicting kind keeps the command on display but changes the permission decision", () => {
  const { update, mapping, events } = running();
  update(command("ls"));
  expect(mapping.permission({ toolCallId: "id", kind: "edit" }, false)).toMatchObject({
    unchanged: false,
    subject: { kind: "command", command: "ls" },
  });
  update({ kind: "edit" });
  expect(events.at(-1)).toMatchObject({
    type: "item-changed",
    content: { tool: { kind: "command", command: "ls" } },
  });
});

test("an unchanged action can be approved after a progress update", async () => {
  const { ask, update, requests } = running();
  const { item, reply } = ask(command("ls"));
  update({ status: "in_progress", ...command("ls") });
  requests.answer(item!.key, { kind: "approval", choice: "0" });
  expect(await reply).toMatchObject({ outcome: { optionId: "yes" } });
});

test.each([
  { title: "Changed" },
  { kind: "other" },
  { name: "Changed" },
  { locations: [{ path: "/different" }] },
  { _meta: { kind: "trust" } },
  { rawInput: { command: "x".repeat(65537) } },
  { content: [{ type: "diff", path: "a", newText: "after" }] },
])("the decision cannot be reused after changing %o", async (fields) => {
  const { ask, update, requests } = running();
  const { item, reply } = ask(edit("a"));
  update(fields);
  requests.answer(item!.key, { kind: "approval", choice: "0" });
  expect(await reply).toMatchObject({ outcome: { outcome: "cancelled" } });
});

test.each([command("\u200B".repeat(8193)), edit("\u200B".repeat(8193))])(
  "an action that no longer fits after marking is refused once",
  async (fields) => {
    const { ask, sink } = running();
    const { item, reply } = ask(fields);
    expect(item).toBeUndefined();
    expect(sink.log).toHaveBeenCalledOnce();
    expect(await reply).toMatchObject({ outcome: { outcome: "selected", optionId: "no" } });
  },
);

test("a non-tool child update cannot create an item in its parent's turn", () => {
  const { update, events } = running();
  update({ sessionUpdate: "notice", severity: "info", title: "child" }, "child");
  expect(events).toEqual([]);
});

test("child tools share the turn's existing tool limit and release their slots at completion", () => {
  const { mapping, update } = running();
  update(command("echo child"), "child");
  for (let i = 1; i < maxToolCalls; i++) {
    mapping.update({
      sessionId: "parent",
      update: {
        sessionUpdate: "tool_call_update",
        toolCallId: String(i),
        title: "reading",
        kind: "read",
      },
    });
  }
  const call = { toolCallId: "id", ...command("ls") };
  expect(mapping.notePermission("id", call)).toBeUndefined();
  update({ status: "completed" }, "child");
  expect(mapping.permission(call, true, "child")).toBeUndefined();
  const version = mapping.notePermission("id", call);
  expect(mapping.current("id", version)).toBe(true);
  expect(mapping.current("id", version, "child")).toBe(false);
  mapping.endTurn({ outcome: "done" });
  expect(mapping.current("id", version)).toBe(false);
});

test("a trust request follows its own action without adding a tool to the timeline", async () => {
  const { ask, events, requests, update } = running();
  const { item, reply } = ask({
    kind: "other",
    name: "trust",
    title: "Trust this folder?",
    rawInput: { path: "a" },
  });
  expect(events.map((event) => event.type)).toEqual(["request"]);
  update({ rawInput: { path: "b" } });
  expect(events.at(-1)).toMatchObject({ type: "item-added", content: { kind: "tool" } });
  requests.answer(item!.key, { kind: "approval", choice: "0" });
  expect(await reply).toMatchObject({ outcome: { outcome: "cancelled" } });
});

test("the agent can ask about trust with the same id again in the next turn", async () => {
  const { ask, events, mapping, requests } = running();
  for (let turn = 1; turn <= 2; turn++) {
    if (turn === 2) mapping.beginTurn();
    const { item, reply } = ask({ kind: "other", name: "trust", title: "Trust this folder?" });
    expect(events.filter((event) => event.type === "request")).toHaveLength(turn);
    requests.answer(item!.key, { kind: "approval", choice: "0" });
    expect(await reply).toMatchObject({ outcome: { optionId: "yes" } });
    requests.end();
    mapping.endTurn({ outcome: "done" });
  }
  expect(events.some((event) => event.type === "item-added")).toBe(false);
});

test.each([{ status: "completed" }, { rawInput: { path: "b" } }])(
  "a person's trust grant cannot follow a changed or finished action %o",
  async (fields) => {
    const { ask, update, requests } = running(copilot, true);
    const { item, reply } = ask({
      kind: "other",
      name: "trust",
      title: "Trust this folder?",
      rawInput: { path: "a" },
    });
    update(fields);
    requests.answer(item!.key, { kind: "approval", choice: "0" });
    expect(await reply).toMatchObject({ outcome: { outcome: "cancelled" } });
  },
);
