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
import { standInScripts, type StandInPlayer } from "./codex-stand-in-scripts.ts";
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
    [commandApproval, { command: "x\rx" }],
    [commandApproval, { additionalPermissions: { fileSystem: { write: ["x".repeat(4000)] } } }],
    [commandApproval, { additionalPermissions: { target: "x".repeat(4000) } }],
    [permissionsApproval, { cwd: "/here", permissions: { network: { hosts: ["example.org"] } } }],
    [permissionsApproval, { cwd: "/here", permissions: { fileSystem: { entries: [{}] } } }],
    [
      permissionsApproval,
      { cwd: "/here", permissions: { fileSystem: { read: null, write: null } } },
    ],
    [permissionsApproval, { cwd: "/here", permissions: { fileSystem: { write: [1] } } }],
    [
      permissionsApproval,
      { cwd: "/here", permissions: { fileSystem: { write: ["x".repeat(65536)] } } },
    ],
    [permissionsApproval, { cwd: "/here", permissions: { unknown: {} } }],
    [permissionsApproval, { cwd: "/here", permissions: { fileSystem: { globScanMaxDepth: 0 } } }],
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
  h.resolve(1);
  lines[15]!.text = "x".repeat(room);
  h.requests.edit("item", edit);
  h.ask(editApproval, {}, 2);
  expect(h.open()).toHaveLength(2);
  h.resolve(2);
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

test("replay protection is bounded per process", () => {
  const h = setup();
  for (let i = 0; i < maxEarlyNotifications; i++)
    h.mapping.request(i, commandApproval, { ...scope, turnId: "stale" });
  expect(h.errors).toEqual([]);
  h.ask(commandApproval, {}, maxEarlyNotifications);
  expect(h.errors).toHaveLength(1);
  expect(h.open()).toEqual([]);
});

const patch = (path: string) => [{ path, kind: { type: "add" }, diff: "content" }];
const file = { type: "fileChange", id: "item", status: "inProgress", changes: patch("a.txt") };
const childScope = { threadId: "child", turnId: "child-turn" };
function childTurn(h: ReturnType<typeof setup>) {
  h.notify("thread/started", { thread: { id: "child", parentThreadId: "parent" } });
  h.notify("turn/started", {
    threadId: "child",
    turn: { id: "child-turn", items: [], status: "inProgress" },
  });
}

test.each([true, false])(
  "a patch update replaces the entire edit before approval (early %s)",
  (early) => {
    for (const changes of [file.changes, []]) {
      const h = setup(early);
      h.notify("item/started", { item: { ...file, changes } });
      h.notify("item/fileChange/patchUpdated", { changes: patch("b.txt") });
      h.notify("item/fileChange/patchUpdated", { turnId: "old", changes: patch("other") });
      h.ask(editApproval);
      if (early) h.start();
      expect(h.prompt()).toMatchObject({ subject: { kind: "edit", changes: [{ path: "b.txt" }] } });
    }
  },
);
test.each(["duplicate", "unreadable", "empty", "root"])(
  "refuses a %s replacement or scope instead of showing the old edit",
  (problem) => {
    const h = setup();
    h.notify("item/started", { item: file });
    if (problem === "duplicate") h.notify("item/started", { item: { ...file, changes: [null] } });
    if (problem === "unreadable")
      h.notify("item/fileChange/patchUpdated", {
        changes: [{ path: "x", kind: { type: "update" }, diff: "unreadable" }],
      });
    if (problem === "empty") h.notify("item/fileChange/patchUpdated", { changes: [] });
    h.ask(editApproval, problem === "root" ? { grantRoot: "/project" } : {});
    expect(h.open()).toEqual([]);
    expect(h.sent).toMatchObject([{ error: {} }]);
  },
);
test("a patch update invalidates the open approval before a person can answer it", () => {
  const h = setup();
  h.notify("item/started", { item: file });
  h.ask(editApproval);
  h.notify("item/fileChange/patchUpdated", { changes: patch("new") });
  h.answer(allow);
  expect(h.events.at(-1)).toMatchObject({ type: "request-withdrawn" });
  expect(h.sent).toMatchObject([{ error: {} }]);
});
test.each([true, false])("a child edit belongs to its active turn alone (early %s)", (early) => {
  const h = setup(early);
  childTurn(h);
  h.notify("item/started", { item: file });
  h.notify("item/started", { ...childScope, item: { ...file, changes: patch("child.txt") } });
  h.ask(editApproval, childScope);
  h.ask(editApproval, {}, 2);
  if (early) h.start();
  expect(h.open().map((e) => e.details)).toMatchObject([
    { reason: "From a subagent.", subject: { kind: "edit", changes: [{ path: "child.txt" }] } },
    { subject: { kind: "edit", changes: [{ path: "a.txt" }] } },
  ]);
});
test.each(["thread/closed", "turn/started"])(
  "a child's previous calls and edits expire on %s",
  (method) => {
    const h = setup();
    childTurn(h);
    h.notify("item/started", { ...childScope, item: file });
    h.ask(commandApproval, childScope);
    h.notify("turn/started", {
      threadId: "child",
      turn: { id: "child-turn", status: "inProgress" },
    });
    expect(h.events).toHaveLength(1);
    h.notify(method, { threadId: "child", turn: { id: "next", status: "inProgress" } });
    h.answer(allow);
    expect(h.events.at(-1)).toMatchObject({ type: "request-withdrawn" });
    expect(h.sent).toEqual([]);
    expect(h.requests.retainedBytes).toBe(0);
    h.ask(commandApproval, childScope, 2);
    expect(h.sent).toMatchObject([{ id: 2, error: {} }]);
  },
);
test("the end of a manual compaction closes the request before the acknowledgement", () => {
  const h = setup();
  h.mapping.turnStarting(true);
  h.start();
  h.ask(commandApproval);
  h.notify("turn/completed", { turn: { id: "turn", status: "completed" } });
  h.answer(allow);
  expect(h.sent).toEqual([]);
  expect(h.events.at(-1)).toMatchObject({ type: "request-withdrawn" });
  h.ask(commandApproval, {}, 2);
  expect(h.sent).toMatchObject([{ id: 2, error: {} }]);
  expect(h.open()).toHaveLength(1);
  h.mapping.compactAcknowledged();
  expect(h.events.at(-1)?.type).toBe("turn-ended");
});
test("a request behind an early turn end receives a refusal", () => {
  const h = setup(true);
  h.notify("turn/completed", { turn: { id: "turn", status: "completed" } });
  h.ask(commandApproval);
  h.start();
  expect(h.open()).toHaveLength(0);
  expect(h.sent).toMatchObject([{ id: 1, error: {} }]);
});
test("a changed call after withdrawal receives exactly one refusal", () => {
  const h = setup();
  h.ask(commandApproval);
  h.resolve(1);
  h.ask(commandApproval);
  expect(h.sent).toEqual([]);
  for (let i = 0; i < 2; i++) h.ask(commandApproval, { command: "changed" });
  expect(h.sent).toMatchObject([{ id: 1, error: {} }]);
  expect(h.open()).toHaveLength(1);
});
test("a foreign call only gets one error", () => {
  const h = setup();
  for (let i = 0; i < 2; i++) h.ask(commandApproval, { threadId: "foreign" });
  expect(h.sent).toMatchObject([{ id: 1, error: {} }]);
});
test("a completed turn's answer is never repeated", () => {
  const h = setup();
  h.ask(commandApproval);
  h.answer(allow);
  h.notify("turn/completed", { turn: { id: "turn", status: "completed" } });
  h.ask(commandApproval);
  h.mapping.turnStarting();
  h.mapping.turnStarted("another");
  h.ask(commandApproval);
  expect(h.sent).toEqual([{ id: 1, result: { decision: "accept" } }]);
});
test("seventeen small calls exceed the adapter limit before the server sees one", () => {
  const h = setup(true);
  for (let id = 0; id < 17; id++) h.ask(commandApproval, {}, id);
  expect(h.errors).toEqual([expect.stringContaining("16")]);
  expect(h.events).toEqual([]);
});
test("terminal input has no session approval", () => {
  const h = setup();
  h.ask(commandApproval, {
    kind: "writeStdin",
    availableDecisions: ["accept", "acceptForSession", "decline"],
  });
  expect(h.prompt()).toMatchObject({ choices: [{ id: "allow-once" }, { id: "deny" }] });
});
test.each([1, "false", null])("a malformed secret flag %s never reaches a person", (isSecret) => {
  const h = setup();
  h.ask(userInput, { questions: [{ ...question, isSecret }] });
  expect(h.open()).toEqual([]);
  expect(h.sent).toMatchObject([{ error: {} }]);
});
test("secret data is removed before buffering even a large early batch", () => {
  const h = setup(true);
  h.ask(userInput, {
    questions: [{ ...question, isSecret: true, question: "private".repeat(160000) }],
  });
  expect(h.requests.retainedBytes).toBeLessThan(200);
  expect(h.errors).toEqual([]);
  h.start();
  expect(h.sent).toMatchObject([{ error: {} }]);
  expect(JSON.stringify([h.raw, h.logs, h.events])).not.toContain("privateprivate");
});
test("ordinary line endings and tabs survive questions and commands", () => {
  const h = setup();
  const multiline = "one\ntwo\r\n\tthree";
  h.ask(userInput, { isBlocking: true, questions: [{ ...question, question: multiline }] });
  h.ask(commandApproval, { command: multiline }, 2);
  expect(h.open().map((e) => e.details)).toMatchObject([
    { questions: [{ text: multiline }] },
    { subject: { command: multiline } },
  ]);
});
const specialGrant = (value: Fields) => ({
  fileSystem: { entries: [{ access: "write", path: { type: "special", value } }] },
});
test.each([
  [permissionsApproval, { permissions: { network: { enabled: true } } }],
  [
    permissionsApproval,
    { cwd: "/here", permissions: specialGrant({ kind: "project_roots", subpath: 123 }) },
  ],
  [permissionsApproval, { cwd: "/here", permissions: specialGrant({ kind: "other" }) }],
  [permissionsApproval, { cwd: "/here", permissions: specialGrant({ kind: "unknown" }) }],
  [
    permissionsApproval,
    { cwd: "/here", permissions: specialGrant({ kind: "root", subpath: "other" }) },
  ],
  [commandApproval, { additionalPermissions: { network: { hosts: ["private"] } } }],
  [
    commandApproval,
    { additionalPermissions: specialGrant({ kind: "project_roots", subpath: 123 }) },
  ],
  [commandApproval, { networkApprovalContext: { host: "private", protocol: "invalid" } }],
] as const)("malformed scope %# is refused with a safe diagnostic", (method, fields) => {
  const h = setup();
  h.ask(method, fields);
  expect(h.open()).toEqual([]);
  expect(h.sent).toMatchObject([{ error: {} }]);
  expect(h.logs).toHaveLength(1);
  expect(h.logs[0]).not.toContain("private");
});
test("the folder, reason and additional grants mark invisible characters and trailing spaces", () => {
  const h = setup();
  const permissions = specialGrant({ kind: "project_roots", subpath: "a\u202eb\u200b " });
  h.ask(commandApproval, { command: "pwd", cwd: "/project/main " });
  const other = setup();
  other.ask(commandApproval, { command: "pwd", cwd: "/project/main" });
  expect(h.prompt()).not.toEqual(other.prompt());
  expect(h.prompt()).toMatchObject({ reason: 'Working folder: "/project/main\\u0020"' });
  const g = setup();
  g.ask(commandApproval, {
    command: "pwd",
    cwd: "/folder\u2066 ",
    reason: "why\u200b",
    additionalPermissions: permissions,
  });
  const shown = g.prompt();
  if (shown.kind !== "approval") throw new Error();
  expect(shown.reason).toContain("\\u2066");
  expect(shown.reason).toContain("\\u200b");
  expect(shown.reason).toContain("\\u202e");
  expect(shown.reason).not.toMatch(/[\u2066\u200b\u202e]/u);
  const k = setup();
  k.ask(permissionsApproval, { cwd: "/folder", permissions });
  const prompt = k.prompt();
  if (prompt.kind !== "approval" || prompt.subject.kind !== "tool") throw new Error();
  expect(prompt.subject.input).not.toContain("\u202e");
  expect(JSON.parse(prompt.subject.input!)).toEqual(permissions);
  k.answer(allow);
  expect(k.sent).toMatchObject([{ result: { permissions } }]);
});

test.each(["elicit", "unsupported"])(
  "the %s stand-in sends a schema-shaped request",
  async (script) => {
    const seen: Fields[] = [];
    const player = {
      thread: "parent",
      turn: "turn",
      params: {},
      folder: "/project",
      answerTurn: async () => {},
      notify: async () => {},
      turnObject: () => ({}),
      itemId: () => "id",
      ask: async (_method: string, params: Fields) => {
        seen.push(params);
        return { result: {} };
      },
    } as unknown as StandInPlayer;
    await standInScripts[script]!(player);
    expect(seen[0]).toMatchObject(
      script === "elicit"
        ? { requestedSchema: { type: "object", properties: {} } }
        : { conversationId: "parent", command: ["pwd"], cwd: "/project", parsedCmd: [] },
    );
  },
);

test("the permission scope on the wire survives every supported path shape", () => {
  const h = setup();
  const paths = [
    { type: "path", path: "/one" },
    { type: "glob_pattern", pattern: "*.txt" },
    ...[
      { kind: "root" },
      { kind: "minimal" },
      { kind: "tmpdir" },
      { kind: "slash_tmp" },
      { kind: "project_roots", subpath: null },
      { kind: "unknown", path: ":example", subpath: "sub" },
    ].map((value) => ({ type: "special", value })),
  ];
  const permissions = { fileSystem: { entries: paths.map((path) => ({ access: "read", path })) } };
  h.ask(permissionsApproval, { cwd: "/here", permissions });
  h.answer(allow);
  expect(h.sent).toEqual([{ id: 1, result: { permissions, scope: "turn" } }]);
});

test("early child turns can ask only after the spawn matches, and stale starts cannot reopen them", () => {
  const h = setup(true);
  const threadId = "child";
  const turnId = "early";
  const start = () =>
    h.notify("turn/started", { threadId, turn: { id: turnId, status: "inProgress" } });
  start();
  h.ask(commandApproval, { threadId, turnId }, 1);
  h.notify("item/completed", {
    item: {
      id: "spawn",
      type: "collabAgentToolCall",
      tool: "spawnAgent",
      senderThreadId: "parent",
      status: "completed",
      receiverThreadIds: [threadId],
      agentsStates: {},
    },
  });
  h.ask(commandApproval, { threadId, turnId }, "1");
  h.start();
  expect(h.prompt()).toMatchObject({ reason: "From a subagent." });
  expect(h.sent).toMatchObject([{ id: 1, error: {} }]);
  h.notify("turn/completed", { threadId, turn: { id: turnId, status: "completed" } });
  expect(h.events).toContainEqual({ type: "request-withdrawn", key: h.open()[0]!.key });
  start();
  h.ask(commandApproval, { threadId, turnId }, 2);
  expect(h.sent).toMatchObject([
    { id: 1, error: {} },
    { id: 2, error: {} },
  ]);
  expect(h.open()).toHaveLength(1);
});

test("a child item kept across turns never grants permission to ask", () => {
  const h = setup();
  const threadId = "child";
  h.notify("item/completed", {
    item: {
      id: "spawn",
      type: "collabAgentToolCall",
      tool: "spawnAgent",
      senderThreadId: "parent",
      status: "completed",
      receiverThreadIds: [threadId],
      agentsStates: {},
    },
  });
  h.notify("turn/started", { threadId, turn: { id: "first", status: "inProgress" } });
  h.notify("turn/completed", { turn: { id: "turn", status: "completed" } });
  h.notify("turn/started", { threadId, turn: { id: "idle", status: "inProgress" } });
  h.ask(commandApproval, { threadId, turnId: "idle" }, 1);
  h.mapping.turnStarting();
  h.mapping.turnStarted("next");
  h.ask(commandApproval, { threadId, turnId: "idle" }, 2);
  expect(h.sent).toMatchObject([
    { id: 1, error: {} },
    { id: 2, error: {} },
  ]);
  expect(h.open()).toHaveLength(0);
});

function childSpawn(h: ReturnType<typeof setup>, id: string) {
  h.notify("item/completed", {
    item: {
      type: "collabAgentToolCall",
      id: "spawn-" + id,
      tool: "spawnAgent",
      status: "completed",
      senderThreadId: "parent",
      receiverThreadIds: [id],
      agentsStates: {},
    },
  });
}

test.each(["review", { thread_spawn: { parent_thread_id: "other", depth: 1 } }])(
  "a conflicting child source %j cannot ask",
  (subAgent) => {
    const h = setup();
    h.notify("thread/started", {
      thread: { id: "child", parentThreadId: "parent", source: { subAgent } },
    });
    childSpawn(h, "child");
    h.notify("turn/started", { threadId: "child", turn: { id: "run", status: "inProgress" } });
    h.ask(commandApproval, { threadId: "child", turnId: "run" });
    expect(h.open()).toHaveLength(0);
    expect(h.sent).toMatchObject([{ error: {} }]);
  },
);

test("display candidates cannot use up a verified child's request place", () => {
  const h = setup();
  for (let i = 0; i < 64; i++)
    h.notify("turn/started", { threadId: "other" + i, turn: { id: "run", status: "inProgress" } });
  childSpawn(h, "child");
  h.notify("turn/started", { threadId: "child", turn: { id: "run", status: "inProgress" } });
  h.ask(commandApproval, { threadId: "child", turnId: "run" });
  expect(h.open()).toHaveLength(1);
  h.notify("thread/closed", { threadId: "child" });
  expect(h.events).toContainEqual({ type: "request-withdrawn", key: h.open()[0]!.key });
  h.notify("turn/started", { threadId: "child", turn: { id: "late", status: "inProgress" } });
  h.ask(commandApproval, { threadId: "child", turnId: "late" }, 2);
  expect(h.sent).toMatchObject([{ id: 2, error: {} }]);
});

test("an ended child's approval cannot reopen after ten thousand foreign starts", () => {
  const h = setup();
  childSpawn(h, "child");
  const start = (threadId: string) =>
    h.notify("turn/started", { threadId, turn: { id: "run", status: "inProgress" } });
  start("child");
  h.notify("turn/completed", { threadId: "child", turn: { id: "run", status: "completed" } });
  for (let i = 0; i < maxEarlyNotifications; i++) start("other" + i);
  start("child");
  h.ask(commandApproval, { threadId: "child", turnId: "run" });
  expect(h.open()).toHaveLength(0);
});

test("contradictory thread metadata withdraws an open approval and releases its child's place", () => {
  const h = setup();
  childTurn(h);
  h.ask(commandApproval, childScope);
  h.notify("thread/started", {
    thread: { id: "child", parentThreadId: "parent", source: { subAgent: "review" } },
  });
  expect(h.events).toContainEqual({ type: "request-withdrawn", key: h.open()[0]!.key });
  h.ask(commandApproval, childScope, 2);
  expect(h.sent).toMatchObject([{ id: 2, error: {} }]);
  for (let i = 0; i < 64; i++) {
    const threadId = "valid" + i;
    h.notify("thread/started", { thread: { id: threadId, parentThreadId: "parent" } });
    h.notify("turn/started", { threadId, turn: { id: "active", status: "inProgress" } });
  }
  h.ask(commandApproval, { threadId: "valid63", turnId: "active" }, 3);
  expect(h.open()).toHaveLength(2);
});
