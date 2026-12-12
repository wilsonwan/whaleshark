import { expect, test, describe } from "vite-plus/test";
import { maxItemBytes, requestDetailsSchema, type Answer } from "@whaleshark/protocol";
import type { AdapterEvent } from "./adapter.ts";
import { CodexMapping, maxEarlyNotifications } from "./codex-mapping.ts";
import { CodexRequests } from "./codex-requests.ts";
import {
  CodexRpc,
  commandApproval,
  editApproval,
  permissionsApproval,
  userInput,
  elicitation,
  maxUnreadBytes,
  type Fields,
  type RpcId,
} from "./codex-rpc.ts";
import { TestClock } from "./test-sessions.ts";
import { jsonBytes, maxContentBytes } from "./item-size.ts";

const scope = { threadId: "parent", turnId: "turn", itemId: "item" };
const question = {
  id: "colour",
  header: "",
  question: "Colour?",
  options: [{ label: "Red", description: "" }],
};
const allow: Answer = { kind: "approval", choice: "allow-once" };
const deny: Answer = { kind: "approval", choice: "deny" };

function setup(early = false) {
  const events: AdapterEvent[] = [];
  const report = (e: AdapterEvent) => events.push(e);
  const sent: Fields[] = [];
  const errors: string[] = [];
  const logs: string[] = [];
  const raw: string[] = [];
  const fail = (s: string) => errors.push(s);
  const state = { unread: 0 };
  const requests = new CodexRequests({
    report,
    fail,
    log: (s) => logs.push(s),
    send: (id, result): boolean => rpc.reply(id, result),
  });
  const mapping = new CodexMapping({
    report,
    drop: () => {},
    requests,
    overflow: () => fail("overflow"),
  });
  const rpc = new CodexRpc({
    write: (line) => sent.push(JSON.parse(line)),
    rawLog: (line) => raw.push(line),
    drop: () => {},
    clock: new TestClock(),
    unreadBytes: () => state.unread,
    onNotification: (m, p) => mapping.notification(m, p),
    onInvalidRequest: () => fail("id"),
    onRequest: (id, m, p) => mapping.request(id, m, p),
  });
  mapping.threadOpened("parent", "model");
  mapping.turnStarting();
  const start = () => mapping.turnStarted("turn");
  if (!early) start();
  const ask = (method: string, fields: Fields = {}, id: RpcId = 1) =>
    rpc.push(JSON.stringify({ method, id, params: { ...scope, ...fields } }) + "\n");
  const notify = (method: string, fields: Fields) =>
    mapping.notification(method, { ...scope, ...fields });
  const resolve = (requestId: RpcId, threadId = "parent") =>
    notify("serverRequest/resolved", { requestId, threadId });
  const open = () => events.filter((e) => e.type === "request");
  const prompt = () => requestDetailsSchema.parse(open()[0]?.details);
  const answer = (value: Answer) => requests.answer(open()[0]!.key, value);
  return {
    state,
    ask,
    notify,
    events,
    sent,
    errors,
    logs,
    raw,
    start,
    requests,
    mapping,
    open,
    prompt,
    answer,
    resolve,
  };
}

describe("Codex approvals", () => {
  test("a human checkpoint identifies the operation, environment and grants, without session or policy choices", () => {
    const h = setup();
    const fields = {
      kind: "humanCommand",
      command: "pwd",
      cwd: "/project",
      reason: "Check",
      environmentId: "machine",
      networkApprovalContext: { host: "example.org", protocol: "https" },
      additionalPermissions: { network: { enabled: true } },
      availableDecisions: [
        "accept",
        "acceptForSession",
        "decline",
        "cancel",
        { acceptWithExecpolicyAmendment: {} },
        { applyNetworkPolicyAmendment: {} },
      ],
    };
    h.ask(commandApproval, fields);
    expect(h.prompt()).toEqual({
      kind: "approval",
      title: "Run a command",
      reason:
        'Check\nWorking folder: /project\nEnvironment: machine\nNetwork: https example.org\nAdditional permissions: {"network":{"enabled":true}}',
      subject: { kind: "command", command: "pwd" },
      choices: [
        { id: "allow-once", label: "Allow once", allows: true },
        { id: "deny", label: "Deny", allows: false },
      ],
    });
    h.answer({ kind: "approval", choice: "allow-session" });
    expect(h.sent).toEqual([]);
    h.answer(allow);
    h.ask(commandApproval, fields);
    h.answer(deny);
    h.resolve(1);
    expect(h.sent).toEqual([{ id: 1, result: { decision: "accept" } }]);
    expect(h.events).toHaveLength(1);
    expect(h.requests.retainedBytes).toBe(0);
  });
  test.each([
    [commandApproval, "writeStdin", "Send input to a terminal"],
    [commandApproval, "command", "Run a command"],
    [editApproval, "apply_patch", "Edit files"],
  ])("shows the supplied details for %s %s", (method, name, title) => {
    const h = setup();
    const fields = name === "writeStdin" ? { kind: name, command: "text" } : {};
    h.ask(method, fields);
    expect(h.prompt()).toMatchObject({
      title,
      subject: { kind: "tool", name, input: JSON.stringify({ ...scope, ...fields }) },
      reason: null,
    });
    h.answer(deny);
    expect(h.sent).toEqual([{ id: 1, result: { decision: "decline" } }]);
  });
  test("acceptForSession alone with decline is an honest pair", () => {
    const h = setup();
    h.ask(commandApproval, { availableDecisions: ["acceptForSession", "decline"] });
    expect(h.prompt()).toMatchObject({ choices: [{ id: "allow-session" }, { id: "deny" }] });
    h.answer({ kind: "approval", choice: "allow-session" });
    expect(h.sent).toEqual([{ id: 1, result: { decision: "acceptForSession" } }]);
  });
  test.each([
    [commandApproval, { availableDecisions: ["accept", "cancel"] }],
    [commandApproval, { availableDecisions: [{ applyNetworkPolicyAmendment: {} }, "decline"] }],
    [commandApproval, { availableDecisions: [{ acceptWithExecpolicyAmendment: {} }, "decline"] }],
    [commandApproval, { command: "x".repeat(65537) }],
    [commandApproval, { reason: "x".repeat(4001) }],
    [commandApproval, { command: "x\u0000" }],
    [commandApproval, { additionalPermissions: { target: "x".repeat(4000) } }],
    [permissionsApproval, { permissions: { network: { hosts: ["example.org"] } } }],
    [permissionsApproval, { permissions: { fileSystem: { entries: [{}] } } }],
    [permissionsApproval, { permissions: { fileSystem: { read: null, write: null } } }],
    [permissionsApproval, { permissions: { fileSystem: { write: [1] } } }],
    [permissionsApproval, { permissions: { fileSystem: { write: ["x".repeat(65536)] } } }],
    [permissionsApproval, { permissions: { unknown: {} } }],
    [permissionsApproval, { permissions: { fileSystem: { globScanMaxDepth: 0 } } }],
  ] as const)("refuses an unrepresentable %s (%#)", (method, fields) => {
    const h = setup();
    h.ask(method, fields);
    expect(h.open()).toEqual([]);
    expect(h.sent).toMatchObject([{ error: { code: -32602 } }]);
    expect(h.events[0]).toMatchObject({ content: { kind: "notice" } });
  });
  test("an uncertain root grant is never labelled as a one-time edit", () => {
    const h = setup();
    h.ask(editApproval, { grantRoot: "/project" });
    expect(h.events).toMatchObject([
      {
        content: {
          kind: "notice",
          text: expect.stringMatching(/rest of this session.*\/project/u),
        },
      },
    ]);
    expect(h.sent).toMatchObject([{ error: { code: -32602 } }]);
  });
  test.each(["allow-once", "allow-session", "deny"])(
    "returns only requested non-null permissions for %s",
    (choice) => {
      const h = setup();
      const fileSystem = {
        entries: [{ access: "write", path: { type: "path", path: "/one" } }],
        globScanMaxDepth: 2,
      };
      const permissions = { network: null, fileSystem: { ...fileSystem, write: null } };
      h.ask(permissionsApproval, { cwd: "/here", permissions });
      expect(h.prompt()).toMatchObject({
        title: "Grant more permissions",
        subject: { kind: "tool", name: "permissions", input: JSON.stringify(permissions) },
        choices: [{ label: "Allow for this turn" }, { id: "allow-session" }, { id: "deny" }],
      });
      h.answer({ kind: "approval", choice });
      expect(h.sent).toEqual([
        {
          id: 1,
          result: {
            permissions: choice === "deny" ? {} : { fileSystem },
            scope: choice === "allow-session" ? "session" : "turn",
          },
        },
      ]);
      expect(h.requests.retainedBytes).toBe(0);
    },
  );
});

test("questions preserve ids even for object property names and a dismissal supplies no input", () => {
  const h = setup();
  const questions = [
    { ...question, id: "__proto__", isOther: true },
    { ...question, options: null },
  ];
  h.ask(userInput, { questions });
  expect(h.prompt()).toEqual({
    kind: "question",
    questions: [
      {
        header: null,
        text: "Colour?",
        written: true,
        multiple: false,
        options: [{ label: "Red", description: null }],
      },
      { header: null, text: "Colour?", written: true, multiple: false, options: [] },
    ],
  });
  h.answer({
    kind: "question",
    answers: [
      { chosen: ["Red"], written: "also" },
      { chosen: [], written: "blue" },
    ],
  });
  expect(h.sent[0]).toEqual({
    id: 1,
    result: {
      answers: { ["__proto__"]: { answers: ["Red", "also"] }, colour: { answers: ["blue"] } },
    },
  });
  h.ask(userInput, { questions }, 2);
  h.requests.answer(h.open()[1]!.key, { kind: "question", answers: null });
  expect(h.sent[1]).toEqual({ id: 2, result: { answers: {} } });
});
test.each(
  [
    [],
    [question, question],
    [{ ...question, id: "x".repeat(257) }],
    [{ ...question, options: [...question.options, ...question.options] }],
    [{ ...question, question: "x".repeat(4001) }],
    [{ ...question, header: "x".repeat(101) }],
    [{ ...question, options: [{ label: "x".repeat(201), description: "" }] }],
    [{ ...question, options: [{ label: "a", description: "x".repeat(4001) }] }],
    [
      {
        ...question,
        options: Array.from({ length: 17 }, (_, i) => ({ label: String(i), description: "" })),
      },
    ],
    Array.from({ length: 9 }, (_, i) => ({ ...question, id: String(i) })),
    [question, { ...question, id: "private", question: "hidden", isSecret: true }],
  ].map((questions) => ({ questions })),
)("rejects an invalid or private batch ($#)", ({ questions }) => {
  const h = setup();
  h.ask(userInput, { questions });
  expect(h.sent).toMatchObject([{ error: { code: -32602 } }]);
  expect(h.open()).toEqual([]);
  expect(JSON.stringify([h.events, h.raw, h.logs])).not.toContain("hidden");
});

test("an MCP request without an active turn is cancelled without an unrelated notice", () => {
  const h = setup();
  h.ask(elicitation, { serverName: "example", turnId: null, message: "private" });
  expect(h.sent).toEqual([{ id: 1, result: { action: "cancel", content: null, _meta: null } }]);
  expect(h.events).toEqual([]);
  expect(h.logs).toHaveLength(1);
  expect(JSON.stringify([h.logs, h.raw])).not.toContain("private");
  h.ask(elicitation, { serverName: "x".repeat(201) }, 2);
  expect(h.events[0]).toMatchObject({
    content: { text: expect.stringContaining("x".repeat(199) + "…") },
  });
});
test("early resolutions keep their order and only matching threads withdraw", () => {
  const h = setup(true);
  h.ask(commandApproval);
  h.resolve("1");
  h.resolve(1, "another");
  h.resolve(1);
  h.resolve(1);
  expect(h.events).toEqual([]);
  h.start();
  expect(h.events).toMatchObject([
    { type: "request" },
    { type: "request-withdrawn", key: h.open()[0]!.key },
  ]);
  h.answer(allow);
  expect(h.sent).toEqual([]);
  expect(h.requests.retainedBytes).toBe(0);
});
test.each(["completed", "failed", "interrupted"])(
  "the turn ending as %s frees the pending call",
  (status) => {
    const h = setup();
    h.ask(commandApproval);
    expect(h.requests.retainedBytes).toBeGreaterThan(0);
    h.notify("turn/completed", { turn: { id: "turn", status } });
    h.answer(allow);
    expect(h.requests.retainedBytes).toBe(0);
    expect(h.sent).toEqual([]);
  },
);
test("mismatched identities are refused without timeline entries", () => {
  const h = setup(true);
  for (const [i, fields] of [
    { threadId: "other" },
    { turnId: null },
    { turnId: "old" },
    { turnId: "t".repeat(257) },
    { itemId: "" },
    { itemId: "x".repeat(257) },
    { threadId: "t".repeat(129) },
  ].entries())
    h.ask(commandApproval, fields, i);
  h.start();
  expect(h.sent).toHaveLength(7);
  expect(h.sent.every((r) => "error" in r)).toBe(true);
  expect(h.events).toEqual([]);
});
test("64 verified children may ask, but never after their own turn ends", () => {
  const h = setup();
  for (let i = 0; i < 65; i++) {
    const threadId = "child" + i;
    h.notify("thread/started", { thread: { id: threadId, parentThreadId: "parent" } });
    h.notify("turn/started", { threadId, turn: { id: "child-turn", status: "inProgress" } });
  }
  const child = { threadId: "child63", turnId: "child-turn" };
  h.ask(userInput, { ...child, questions: [question] });
  expect(h.prompt()).toMatchObject({ questions: [{ text: "From a subagent. Colour?" }] });
  h.notify("turn/completed", { ...child, turn: { id: "child-turn", status: "completed" } });
  h.ask(commandApproval, child, 2);
  h.ask(commandApproval, { ...child, threadId: "child64" }, 3);
  expect(h.open()).toHaveLength(1);
  expect(h.sent).toMatchObject([
    { id: 2, error: {} },
    { id: 3, error: {} },
  ]);
});
test("an early spawn and active turn verify the receiver of a collab call", () => {
  const h = setup(true);
  h.notify("item/completed", {
    item: {
      id: "spawn",
      type: "collabAgentToolCall",
      senderThreadId: "parent",
      tool: "spawnAgent",
      status: "completed",
      receiverThreadIds: ["child"],
      agentsStates: {},
    },
  });
  h.notify("turn/started", { threadId: "child", turn: { id: "active", status: "inProgress" } });
  h.ask(commandApproval, { threadId: "child", turnId: "active" });
  h.start();
  expect(h.prompt()).toMatchObject({ reason: "From a subagent." });
});
test("ambiguous re-use fails without answering the second call", () => {
  const h = setup();
  h.ask(commandApproval, { command: "pwd" });
  h.ask(commandApproval, { command: "different" });
  expect(h.errors).toHaveLength(1);
  expect(h.open()).toHaveLength(1);
  expect(h.sent).toEqual([]);
});
test("supported requests use exact numeric and bounded string ids and respect backpressure", () => {
  const h = setup();
  h.ask(commandApproval, {}, Number.MAX_SAFE_INTEGER + 1);
  h.ask(commandApproval, {}, "x".repeat(257));
  expect(h.errors).toEqual(["id", "id"]);
  h.ask(commandApproval, { itemId: "i".repeat(256), command: "x".repeat(65536) }, "x".repeat(256));
  h.state.unread = maxUnreadBytes;
  h.answer(allow);
  expect(h.sent).toEqual([{ id: "x".repeat(256), result: { decision: "accept" } }]);
  h.state.unread++;
  h.ask(commandApproval, {}, Number.MAX_SAFE_INTEGER);
  h.requests.answer(h.open()[1]!.key, deny);
  expect(h.sent).toHaveLength(1);
  expect(h.errors).toHaveLength(3);
});
test("the early buffer cannot evict a waiting call", () => {
  const h = setup(true);
  h.ask(commandApproval);
  for (let i = 0; i < maxEarlyNotifications; i++)
    h.notify("item/agentMessage/delta", { delta: "x" });
  expect(h.errors).toEqual(["overflow"]);
});
test("sixteen maximum-size early calls fit and are freed on a refused start", () => {
  const h = setup(true);
  const params = { ...scope, command: "x", pad: "" };
  params.pad = "x".repeat(maxItemBytes - jsonBytes(params));
  for (let i = 0; i < 16; i++) h.ask(commandApproval, params, i);
  expect(h.requests.retainedBytes).toBe(16 * maxItemBytes);
  expect(h.errors).toEqual([]);
  h.ask(commandApproval, params, 17);
  expect(h.errors).toHaveLength(1);
  h.mapping.turnRefused();
  expect(h.requests.retainedBytes).toBe(0);
  const other = setup();
  other.ask(commandApproval, { ...params, pad: params.pad + "x" });
  expect(other.errors).toHaveLength(1);
});
test("a full edit is retained only while open and never offered with a shortened target", () => {
  const h = setup();
  const item = {
    type: "fileChange",
    id: "item",
    status: "inProgress",
    changes: [{ path: "p".repeat(65537), kind: { type: "add" }, diff: "x" }],
  };
  h.notify("item/started", { item });
  expect(h.requests.retainedBytes).toBeGreaterThan(65536);
  h.ask(editApproval);
  expect(h.open()).toHaveLength(0);
  h.notify("item/completed", { item: { ...item, status: "declined" } });
  expect(h.requests.retainedBytes).toBe(0);
  h.notify("item/started", {
    item: {
      ...item,
      changes: [{ path: "p", kind: { type: "add" }, diff: "x".repeat(maxContentBytes) }],
    },
  });
  h.ask(editApproval, {}, 2);
  expect(h.open()).toHaveLength(0);
});

test("early edits share the request budget and release it on replay or eviction", () => {
  const item = {
    type: "fileChange",
    id: "item",
    status: "inProgress",
    changes: [{ path: "p", kind: { type: "add" }, diff: "x" }],
  };
  const h = setup(true);
  h.notify("item/started", { item });
  expect(h.requests.retainedBytes).toBe(jsonBytes({ ...scope, item }));
  h.start();
  h.ask(editApproval);
  expect(h.prompt()).toMatchObject({
    subject: { kind: "edit" },
    choices: [{ id: "allow-once" }, { id: "allow-session" }, { id: "deny" }],
  });
  h.answer({ kind: "approval", choice: "allow-session" });
  expect(h.sent).toEqual([{ id: 1, result: { decision: "acceptForSession" } }]);
  h.notify("item/completed", { item: { ...item, status: "completed" } });
  expect(h.requests.retainedBytes).toBe(0);

  const other = setup(true);
  other.notify("item/started", { item });
  for (let i = 0; i < maxEarlyNotifications; i++)
    other.notify("item/agentMessage/delta", { delta: "x" });
  expect(other.requests.retainedBytes).toBe(0);
  const full = setup(true);
  const large = { ...item, pad: "x".repeat(maxItemBytes) };
  for (let i = 0; i < 15; i++) full.notify("item/started", { item: large });
  expect(full.errors).toEqual([]);
  full.notify("item/started", { item: large });
  expect(full.errors).toHaveLength(1);
});

test("a complete edit fits exactly at the item budget and one more byte prevents approval", () => {
  const h = setup();
  const lines = Array.from({ length: 16 }, (_, i) => ({
    kind: "added" as const,
    text: i === 15 ? "" : "x".repeat(65536),
  }));
  const edit = {
    kind: "edit" as const,
    changesOmitted: 0,
    changes: [
      {
        change: "added" as const,
        path: "p",
        binary: false,
        linesOmitted: 0,
        hunks: [{ oldStart: 0, newStart: 1, lines }],
      },
    ],
  };
  h.requests.edit("item", edit);
  h.ask(editApproval);
  const room =
    maxContentBytes -
    jsonBytes({ kind: "request", request: "r".repeat(64), outcome: "open", details: h.prompt() });
  lines[15]!.text = "x".repeat(room);
  h.requests.edit("item", edit);
  h.ask(editApproval, {}, 2);
  expect(h.open()).toHaveLength(2);
  lines[15]!.text += "x";
  h.requests.edit("item", edit);
  h.ask(editApproval, {}, 3);
  expect(h.open()).toHaveLength(2);
  expect(h.sent).toMatchObject([{ id: 3, error: { code: -32602 } }]);
});

test("the adapter cannot approve a hidden edit target or remember more than a thousand edits", () => {
  const h = setup();
  h.notify("item/started", {
    item: {
      type: "fileChange",
      id: "item",
      status: "inProgress",
      changes: [{ path: "p\u0000", kind: { type: "add" }, diff: "x" }],
    },
  });
  h.ask(editApproval);
  expect(h.open()).toEqual([]);
  for (let i = 1; i < 1000; i++) h.requests.edit(String(i), null);
  expect(h.errors).toEqual([]);
  h.requests.edit("extra", null);
  expect(h.errors).toHaveLength(1);
});

test("replay protection is bounded per turn", () => {
  const h = setup();
  for (let i = 0; i < maxEarlyNotifications; i++)
    h.mapping.request(i, commandApproval, { ...scope, turnId: "stale" });
  expect(h.errors).toEqual([]);
  h.ask(commandApproval, {}, maxEarlyNotifications);
  expect(h.errors).toHaveLength(1);
  expect(h.open()).toEqual([]);
});
