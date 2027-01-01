import { DatabaseSync } from "node:sqlite";
import { realpathSync } from "node:fs";
import { FolderApprovals, type OfferFolder } from "./folder-approvals.ts";
import { GivenSecrets } from "./given-secrets.ts";
import { answerForm, closingOf } from "./requests.ts";
import { plainText, TextCleaner } from "./clean-text.ts";
import { expect, test, describe } from "vite-plus/test";
import { maxItemBytes, requestDetailsSchema, type Answer } from "@whaleshark/protocol";
import type { AdapterEvent } from "./adapter.ts";
import { CodexMapping, maxEarlyNotifications } from "./codex-mapping.ts";
import { CodexRequests } from "./codex-requests.ts";
import { parseExactly } from "./hub/exact-json.ts";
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
const remember: Answer = { kind: "approval", choice: "allow-session" };
const deny: Answer = { kind: "approval", choice: "deny" };

function setup(
  early = false,
  asksPerson?: (tool: string) => boolean,
  clean = plainText,
  offerFolder?: OfferFolder,
  readAccount?: () => Promise<string | undefined>,
) {
  const events: AdapterEvent[] = [];
  const report = (e: AdapterEvent) => events.push(e);
  const sent: Fields[] = [];
  const errors: string[] = [];
  const logs: string[] = [];
  const raw: string[] = [];
  const fail = (s: string) => errors.push(s);
  const state = { unread: 0, mayRemember: true, account: "first" };
  const requests = new CodexRequests({
    clean,
    report,
    fail,
    log: (s) => logs.push(s),
    send: (id, result): boolean => rpc.reply(id, result),
    asksPerson,
    mayRemember: () => state.mayRemember,
    accountKey: () => state.account,
    offerFolder,
    readAccount,
  });
  const mapping = new CodexMapping({
    clean,
    report,
    drop: () => {},
    requests,
    overflow: () => fail("overflow"),
  });
  const rpc = new CodexRpc({
    clean,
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
    rpc,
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
        { id: "allow-once", label: "Allow once", allows: true, reach: "once" },
        { id: "deny", label: "Deny", allows: false },
      ],
    });
    expect(h.events.findLast((event) => event.type === "request")).toMatchObject({
      folder: "/project",
      more: "Runs in another environment, uses the network, gets more permissions",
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
  test("without a decline, a no cancels, and the card says that this stops the turn", () => {
    const h = setup();
    const amendment = { acceptWithExecpolicyAmendment: { execpolicy_amendment: ["pwd"] } };
    const fields = { command: "pwd", availableDecisions: ["accept", amendment, "cancel"] };
    h.ask(commandApproval, fields);
    expect(h.prompt()).toMatchObject({
      choices: [
        { id: "allow-once", label: "Allow once", allows: true, reach: "once" },
        { id: "deny", label: "Deny and stop", allows: false },
      ],
    });
    expect(h.open()[0]).toMatchObject({ denyStops: true });
    h.answer(deny);
    expect(h.sent).toEqual([{ id: 1, result: { decision: "cancel" } }]);
  });
  test("without a decline, a yes allows once", () => {
    const h = setup();
    h.ask(commandApproval, { command: "pwd", availableDecisions: ["accept", "cancel"] });
    h.answer(allow);
    expect(h.sent).toEqual([{ id: 1, result: { decision: "accept" } }]);
  });
  test("acceptForSession alone with decline is an honest pair", () => {
    const h = setup();
    h.ask(commandApproval, { availableDecisions: ["acceptForSession", "decline"] });
    expect(h.prompt()).toMatchObject({ choices: [{ id: "allow-session" }, { id: "deny" }] });
    h.answer({ kind: "approval", choice: "allow-session" });
    expect(h.sent).toEqual([{ id: 1, result: { decision: "acceptForSession" } }]);
  });
  test.each([
    [commandApproval, { availableDecisions: ["accept"] }],
    [commandApproval, { availableDecisions: ["accept", { acceptWithExecpolicyAmendment: {} }] }],
    [commandApproval, { availableDecisions: [{ applyNetworkPolicyAmendment: {} }, "decline"] }],
    [commandApproval, { command: "x".repeat(65537) }],
    [commandApproval, { command: "x\u0000" }],
    [commandApproval, { additionalPermissions: { fileSystem: { write: ["x".repeat(4000)] } } }],
    [permissionsApproval, { cwd: "/here", permissions: { network: { hosts: ["example.org"] } } }],
    [permissionsApproval, { cwd: "/here", permissions: { fileSystem: { entries: [{}] } } }],
    [permissionsApproval, { cwd: "/here", permissions: { fileSystem: { write: [1] } } }],
    [permissionsApproval, { cwd: "/here", permissions: { unknown: {} } }],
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
        choices: [
          { label: "Allow for this turn", reach: "turn" },
          { id: "allow-session", reach: "session", words: "Only the permissions shown" },
          { id: "deny" },
        ],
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
      h.ask(permissionsApproval, { cwd: "/here", permissions }, 2);
      expect(h.open()).toHaveLength(2);
    },
  );
});

test("a cleaned option matches the answer form and sends its original label", () => {
  const secrets = new GivenSecrets();
  secrets.add(1, "private-value");
  secrets.add(1, "another-value");
  const clean = new TextCleaner(secrets);
  const h = setup(false, undefined, clean);
  const options = ["private-value", "another-value"].map((label) => ({ label, description: "" }));
  h.ask(userInput, { questions: [{ ...question, options }] });
  const prompt = h.prompt();
  if (prompt.kind !== "question") throw new Error("Expected a question");
  const labels = prompt.questions[0]!.options.map(({ label }) => clean.whole(label));
  const answers = [{ chosen: [labels[0]!], written: null }];
  const answer: Answer = { kind: "question", answers };
  expect(closingOf(answerForm(prompt), answer)).toEqual({ outcome: "answered", answers });
  expect(labels).toEqual(["[secret]", "[secret] (2)"]);
  h.answer(answer);
  expect(h.sent[0]).toEqual({
    id: 1,
    result: { answers: { colour: { answers: ["private-value"] } } },
  });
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
test("Codex may call a tool that asks the person itself, and no other", () => {
  const h = setup(false, (tool) => tool === "schedule_create");
  const meta = { codex_approval_kind: "mcp_tool_call", tool_name: "schedule_create" };
  const from = { serverName: "whaleshark", mode: "form", message: "Allow?", _meta: meta };
  h.ask(elicitation, from);
  expect(h.sent).toEqual([{ id: 1, result: { action: "accept", content: null, _meta: null } }]);
  expect(h.events).toEqual([]);
  const others = [
    { ...from, serverName: "example" },
    { ...from, turnId: "another" },
    { ...from, _meta: null },
    { ...from, _meta: { ...meta, tool_name: "terminal_send" } },
    { ...from, _meta: { ...meta, codex_approval_kind: "other" } },
  ];
  others.forEach((params, index) => h.ask(elicitation, params, index + 2));
  expect(h.sent.slice(1)).toEqual(
    others.map((_, index) => ({
      id: index + 2,
      result: { action: "cancel", content: null, _meta: null },
    })),
  );
});
const toolCall = {
  serverName: "tickets",
  environmentId: null,
  mode: "form",
  message: 'Allow the tickets MCP server to run tool "create"?',
  requestedSchema: { type: "object", properties: {} },
  itemId: undefined,
  _meta: {
    codex_approval_kind: "mcp_tool_call",
    persist: ["session", "always"],
    tool_name: "create",
    tool_title: "Create a ticket",
    tool_description: "Create",
    tool_params: { title: "Fix", n: 2 },
    tool_params_display: [{ name: "title", value: "Fix", display_name: "title" }],
  },
};
test.each([
  { answer: allow, action: "accept" },
  { answer: deny, action: "cancel" },
])("a tool of an MCP server shows its inputs and waits, then $action", ({ answer, action }) => {
  const h = setup();
  h.ask(elicitation, toolCall);
  expect(h.sent).toEqual([]);
  expect(h.open()).toHaveLength(1);
  expect(h.prompt()).toEqual({
    kind: "approval",
    title: "Use create from tickets?",
    reason: null,
    subject: { kind: "tool", name: "tickets.create", input: '{"title":"Fix","n":2}' },
    choices: [
      { id: "allow-once", label: "Allow once", allows: true, reach: "once" },
      {
        id: "allow-session",
        label: "Allow create from tickets with these exact inputs for this session",
        allows: true,
        reach: "session",
        words: "create from tickets with these exact inputs",
      },
      { id: "deny", label: "Deny", allows: false },
    ],
  });
  h.answer(answer);
  h.answer(allow);
  expect(h.sent).toEqual([{ id: 1, result: { action, content: null, _meta: null } }]);
  expect(h.open()).toHaveLength(1);
  expect(h.requests.retainedBytes).toBe(0);
  h.ask(elicitation, toolCall, 2);
  expect(h.open()).toHaveLength(2);
});

function toolFolder() {
  const db = new DatabaseSync(":memory:");
  const store = new FolderApprovals(db, () => 100);
  const path = realpathSync(".");
  const open = (
    agent = "codex",
    project = "local",
    readAccount?: () => Promise<string | undefined>,
  ) =>
    setup(
      false,
      undefined,
      plainText,
      store.bind({ path, agent, project }, plainText, () => true),
      readAccount,
    );
  return { db, store, open };
}

const allowFolder: Answer = { kind: "approval", choice: "allow-folder" };

test("a deferred account check cannot reopen a withdrawn request or reuse an uncertain account", async () => {
  const { db, open } = toolFolder();
  try {
    const lookup = Promise.resolve("first");
    const h = open("codex", "local", () => lookup);
    h.ask(elicitation, toolCall);
    h.ask(elicitation, toolCall, 2);
    expect(h.open()).toHaveLength(0);
    h.resolve(1);
    await lookup;
    expect(h.open()).toHaveLength(1);
    expect(h.prompt()).toHaveProperty("folderChoice");
    h.state.account = "other";
    h.answer(allowFolder);
    expect(h.sent).toEqual([]);
    h.answer(allow);
    expect(h.sent).toMatchObject([{ id: 2 }]);
    const unknown = open("codex", "local", () => Promise.resolve(undefined));
    unknown.ask(elicitation, toolCall);
    await Promise.resolve();
    expect(unknown.prompt()).not.toHaveProperty("folderChoice");
    unknown.answer(allow);
    expect(unknown.sent).toMatchObject([{ id: 1 }]);
  } finally {
    db.close();
  }
});

test("a delivered folder answer covers only matching calls in the granting turn until cancelled", () => {
  const { db, store, open } = toolFolder();
  try {
    const h = open();
    h.ask(elicitation, toolCall);
    h.answer(allowFolder);
    h.ask(elicitation, toolCall, 2);
    expect(h.sent).toEqual(
      [1, 2].map((id) => ({ id, result: { action: "accept", content: null, _meta: null } })),
    );
    expect(h.open()).toHaveLength(1);
    expect(store.list()).toEqual([]);
    h.ask(elicitation, external({ title: "Fix", n: 3 }), 3);
    h.state.account = "second";
    h.ask(elicitation, toolCall, 4);
    expect(h.open()).toHaveLength(3);
    h.state.account = "first";
    h.notify("turn/completed", { turn: { id: "turn", status: "interrupted" } });
    expect(store.list()).toEqual([]);
    h.mapping.turnStarting();
    h.mapping.turnStarted("next");
    h.ask(elicitation, { ...toolCall, turnId: "next" }, 5);
    expect(h.open()).toHaveLength(4);
  } finally {
    db.close();
  }
});

test("lasting external calls bind the exact inputs and metadata to the account, agent and folder", () => {
  const { db, store, open } = toolFolder();
  try {
    const h = open();
    h.ask(elicitation, toolCall);
    expect(h.prompt()).toMatchObject({ folderChoice: { id: "allow-folder", project: "local" } });
    h.answer(allowFolder);
    expect(h.sent).toEqual([{ id: 1, result: { action: "accept", content: null, _meta: null } }]);
    expect(store.list()).toEqual([]);
    h.notify("turn/completed", { turn: { id: "turn", status: "completed" } });
    const [saved] = store.list();
    expect(saved.rule).toEqual({
      kind: "tool",
      server: "tickets",
      tool: "create",
      input: '{"title":"Fix","n":2}',
    });
    expect(JSON.stringify(db.prepare("SELECT * FROM folder_approvals").all())).not.toContain(
      "first",
    );
    const next = open();
    next.ask(elicitation, external({ n: 2, title: "Fix" }));
    expect(next.sent).toEqual(h.sent);
    const changes = [
      external({ n: 3, title: "Fix" }),
      { ...toolCall, cwd: "/elsewhere" },
      { ...toolCall, environmentId: "remote" },
      { ...toolCall, serverName: "other" },
      { ...toolCall, _meta: { ...toolCall._meta, connector_id: "other" } },
      { ...toolCall, _meta: { ...toolCall._meta, tool_name: "update" } },
      { ...toolCall, _meta: { ...toolCall._meta, persist: ["session"] } },
    ];
    changes.forEach((params, i) => next.ask(elicitation, params, i + 2));
    expect(next.open()).toHaveLength(changes.length);
    expect(next.open().at(-1)?.details).not.toHaveProperty("folderChoice");
    next.state.account = "second";
    next.ask(elicitation, toolCall, 20);
    next.state.account = "";
    next.ask(elicitation, toolCall, 21);
    expect(next.open().at(-1)?.details).not.toHaveProperty("folderChoice");
    expect(next.sent).toHaveLength(1);
    for (const separate of [open("other"), open("codex", "other")]) {
      separate.ask(elicitation, toolCall);
      expect(separate.open()).toHaveLength(1);
    }
    store.revoke([saved.id]);
    next.state.account = "first";
    next.ask(elicitation, toolCall, 22);
    expect(next.open()).toHaveLength(changes.length + 3);
  } finally {
    db.close();
  }
});

test.each(["withdrawn", "failed delivery", "cancelled", "mode change", "account change"])(
  "no lasting tool permission after %s",
  (reason) => {
    const { db, store, open } = toolFolder();
    try {
      const h = open();
      h.ask(elicitation, { ...toolCall, _meta: { ...toolCall._meta, persist: "always" } });
      expect(h.prompt()).toMatchObject({
        choices: [{ id: "allow-once" }, { id: "deny" }],
        folderChoice: { reach: "always" },
      });
      if (reason === "withdrawn") h.resolve(1);
      if (reason === "failed delivery") h.state.unread = maxUnreadBytes + 1;
      h.answer(allowFolder);
      if (reason === "mode change") h.requests.clearApprovals();
      if (reason === "account change") h.state.account = "other";
      h.notify("turn/completed", {
        turn: { id: "turn", status: reason === "cancelled" ? "interrupted" : "completed" },
      });
      expect(store.list()).toEqual([]);
    } finally {
      db.close();
    }
  },
);

function external(input: Fields) {
  return { ...toolCall, _meta: { ...toolCall._meta, tool_params: input } };
}

test.each([
  ["9007199254740992", "9007199254740993"],
  ["0.1", "0.10000000000000001"],
  ["1e400", "null"],
  ["9007199254740993", '{"rawJSON":"9007199254740993"}'],
])("tool inputs keep %s distinct from %s through replay", (first, second) => {
  const h = setup(true);
  const record = (value: string) => external({ records: [parseExactly(value)] });
  h.ask(elicitation, record(first));
  h.start();
  h.answer(remember);
  h.ask(elicitation, record(second), 2);
  h.ask(elicitation, record(first), 3);
  expect(h.sent.map(({ id }) => id)).toEqual([1, 3]);
  expect(h.open().map(({ details }) => details)).toMatchObject([
    { subject: { input: `{"records":[${first}]}` } },
    { subject: { input: `{"records":[${second}]}` } },
  ]);
});

test("an input too deep to read exactly is cancelled without logging the request", () => {
  const h = setup();
  const params = { ...scope, ...external({ records: "nested" }) };
  const line = JSON.stringify({ id: 1, method: elicitation, params });
  const nested = "[".repeat(20_000) + "9007199254740993" + "]".repeat(20_000);
  h.rpc.push(line.replace('"nested"', nested) + "\n");
  expect(h.sent).toEqual([{ id: 1, result: { action: "cancel", content: null, _meta: null } }]);
  expect(h.raw.join("")).not.toContain("9007199254740993");
  expect(h.open()).toEqual([]);
});

test("a session answer accepts only subsequent identical external calls and sends no permission change", () => {
  const h = setup();
  const args = { title: "Fix", fields: { done: false, numbers: [1, 2], owner: null } };
  const same = external({ fields: { owner: null, numbers: [1, 2], done: false }, title: "Fix" });
  h.ask(elicitation, external(args));
  h.ask(elicitation, external(args), 2);
  h.answer(remember);
  h.ask(elicitation, same, 3);
  const result = { action: "accept", content: null, _meta: null };
  expect(h.sent).toEqual([
    { id: 1, result },
    { id: 3, result },
  ]);
  expect(h.open()).toHaveLength(2);
  h.requests.answer(h.open()[1]!.key, deny);
  expect(h.sent.at(-1)).toMatchObject({ id: 2, result: { action: "cancel" } });
  h.notify("turn/completed", { turn: { id: "turn", status: "completed" } });
  h.mapping.turnStarting();
  h.mapping.turnStarted("next");
  h.ask(elicitation, { ...same, turnId: "next" }, 4);
  expect(h.sent.at(-1)).toEqual({ id: 4, result });
  expect(h.requests.retainedBytes).toBe(0);
  const changes = [
    { ...same, serverName: "other" },
    { ...same, _meta: { ...same._meta, tool_name: "update" } },
    external({ ...args, title: "Fix " }),
    external({ ...args, fields: { ...args.fields, numbers: [2, 1] } }),
    external({ ...args, fields: { ...args.fields, numbers: [1, "2"] } }),
    external({ ...args, fields: { done: false, numbers: [1, 2] } }),
    external({ ...args, extra: true }),
    { ...same, _meta: { ...same._meta, persist: [] } },
    { ...same, _meta: { ...same._meta, persist: undefined } },
    { ...same, _meta: { ...same._meta, connector_id: "another-account" } },
    { ...same, cwd: "/elsewhere" },
    { ...same, environmentId: "remote" },
  ];
  changes.forEach((params, i) => h.ask(elicitation, { ...params, turnId: "next" }, i + 5));
  expect(h.open()).toHaveLength(2 + changes.length);
  expect(h.sent).toHaveLength(4);
  expect(h.errors).toEqual([]);
});

test("a call that Codex lets a session remember by one word is remembered", () => {
  const h = setup();
  const call = { ...toolCall, _meta: { ...toolCall._meta, persist: "session" } };
  h.ask(elicitation, call);
  h.answer(remember);
  h.ask(elicitation, call, 2);
  expect(h.sent.map(({ id }) => id)).toEqual([1, 2]);
});

test.each(["withdrawal", "failed delivery", "interruption", "changed mode", "new thread"])(
  "an external call needs a fresh answer after %s",
  (end) => {
    const h = setup();
    h.ask(elicitation, toolCall);
    if (end === "withdrawal") h.resolve(1);
    if (end === "failed delivery") h.state.unread = maxUnreadBytes + 1;
    h.answer(remember);
    h.state.unread = 0;
    const status = end === "interruption" ? "interrupted" : "completed";
    h.notify("turn/completed", { turn: { id: "turn", status } });
    if (end === "changed mode") h.requests.clearApprovals();
    if (end === "new thread") h.mapping.threadOpened("fresh", "model");
    h.mapping.turnStarting();
    h.mapping.turnStarted("next");
    const threadId = end === "new thread" ? "fresh" : "parent";
    h.ask(elicitation, { ...toolCall, threadId, turnId: "next" }, 2);
    expect(h.open()).toHaveLength(2);
    expect(h.sent.some(({ id }) => id === 2)).toBe(false);
    if (end === "failed delivery") expect(h.errors).toContain("Codex did not read its answers.");
  },
);

test("a hidden input, a long rule and a request for a person can only be allowed once", () => {
  const secrets = new GivenSecrets();
  secrets.add(1, "private-value");
  for (const params of [
    external({ nested: ["private-value"] }),
    external({ title: "[secret]" }),
    external({ title: "[hidden]" }),
    { ...toolCall, serverName: "x".repeat(80) },
    { ...toolCall, serverName: "whaleshark" },
    { ...toolCall, _meta: { ...toolCall._meta, persist: ["always"] } },
    { ...toolCall, _meta: { ...toolCall._meta, persist: "always" } },
    { ...toolCall, _meta: { ...toolCall._meta, persist: undefined } },
  ]) {
    const h = setup(false, undefined, new TextCleaner(secrets));
    h.ask(elicitation, params);
    expect(h.prompt()).toMatchObject({ choices: [{ id: "allow-once" }, { id: "deny" }] });
    h.answer(remember);
    expect(h.sent).toEqual([]);
    h.answer(allow);
    h.ask(elicitation, params, 2);
    expect(h.open()).toHaveLength(2);
  }
});

test("a remembered call still checks its thread, mode, form and newly hidden values", () => {
  const secrets = new GivenSecrets();
  const h = setup(false, undefined, new TextCleaner(secrets));
  const call = external({ title: "private-value" });
  h.ask(elicitation, call);
  h.answer(remember);
  h.requests.paired("child", "child-turn");
  h.ask(elicitation, { ...call, threadId: "child", turnId: "child-turn" }, 2);
  h.state.mayRemember = false;
  h.ask(elicitation, call, 3);
  h.state.mayRemember = true;
  h.ask(
    elicitation,
    { ...call, requestedSchema: { properties: { value: { type: "string" } } } },
    4,
  );
  secrets.add(1, "private-value");
  h.ask(elicitation, call, 5);
  expect(h.sent).toEqual([
    { id: 1, result: { action: "accept", content: null, _meta: null } },
    { id: 4, result: { action: "cancel", content: null, _meta: null } },
  ]);
  expect(h.open()).toHaveLength(4);
  for (const { details } of h.open().slice(1))
    expect(details).toMatchObject({ choices: [{ id: "allow-once" }, { id: "deny" }] });
  expect(h.open().at(-1)?.details).toMatchObject({ subject: { input: '{"title":"[secret]"}' } });
});

test("identical display names never merge two external server and tool identities", () => {
  const h = setup();
  h.ask(elicitation, { ...toolCall, serverName: "work.tickets" });
  h.answer(remember);
  h.ask(
    elicitation,
    {
      ...toolCall,
      serverName: "work",
      _meta: { ...toolCall._meta, tool_name: "tickets.create" },
    },
    2,
  );
  expect(h.open()).toHaveLength(2);
  expect(h.sent).toHaveLength(1);
});
test("a tool of Whaleshark that does not ask itself asks through Codex", () => {
  const h = setup(false, (tool) => tool === "schedule_create");
  h.ask(elicitation, {
    ...toolCall,
    serverName: "whaleshark",
    _meta: { ...toolCall._meta, tool_name: "terminal_send" },
  });
  expect(h.sent).toEqual([]);
  expect(h.prompt()).toMatchObject({ subject: { name: "whaleshark.terminal_send" } });
});
test("a tool call that cannot be shown whole is cancelled without a question", () => {
  const meta = toolCall._meta;
  const { tool_params: _, ...withoutInput } = meta;
  const unshown = [
    { _meta: withoutInput },
    { _meta: { ...meta, tool_params: "title" } },
    { _meta: { ...meta, tool_params: { text: "x".repeat(maxContentBytes) } } },
    { _meta: { ...meta, tool_name: undefined } },
    { _meta: { ...meta, tool_name: " " } },
    { serverName: undefined },
    { mode: "url", url: "https://example.org", elicitationId: "e" },
    { requestedSchema: { type: "object", properties: { value: { type: "string" } } } },
    { requestedSchema: undefined },
  ];
  for (const change of unshown) {
    const h = setup();
    h.ask(elicitation, { ...toolCall, ...change });
    expect(h.sent, JSON.stringify(change).slice(0, 200)).toEqual([
      { id: 1, result: { action: "cancel", content: null, _meta: null } },
    ]);
    expect(h.open()).toEqual([]);
    expect(h.events).toMatchObject([{ type: "item-added", content: { kind: "notice" } }]);
  }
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
test.each(["interrupted"])("the turn ending as %s frees the pending call", (status) => {
  const h = setup();
  h.ask(commandApproval);
  expect(h.requests.retainedBytes).toBeGreaterThan(0);
  h.notify("turn/completed", { turn: { id: "turn", status } });
  h.answer(allow);
  expect(h.requests.retainedBytes).toBe(0);
  expect(h.sent).toEqual([]);
});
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
test("a nested worker can ask after activity confirms its parent", () => {
  const h = setup();
  const turn = { id: "run", status: "inProgress" };
  h.notify("turn/started", { threadId: "worker1", turn });
  h.notify("item/completed", {
    threadId: "worker1",
    turnId: "run",
    item: {
      id: "spawn",
      type: "collabAgentToolCall",
      tool: "spawnAgent",
      senderThreadId: "worker1",
      status: "completed",
      receiverThreadIds: ["worker2"],
      agentsStates: {},
    },
  });
  h.notify("turn/started", { threadId: "worker2", turn });
  h.notify("item/started", {
    item: { id: "call", type: "subAgentActivity", kind: "started", agentThreadId: "worker1" },
  });
  h.ask(userInput, { threadId: "worker2", turnId: "run", questions: [question] });
  expect(h.sent).toEqual([]);
  expect(h.prompt()).toMatchObject({ questions: [{ text: "From a subagent. Colour?" }] });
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
test.each(["duplicate", "unreadable", "empty"])(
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
test.each(["false"])("a malformed secret flag %s never reaches a person", (isSecret) => {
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
  [permissionsApproval, { cwd: "/here", permissions: specialGrant({ kind: "other" }) }],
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

test.each([
  ["activity", "turn"],
  ["turn", "turn"],
  ["activity", "activity only"],
  ["turn", "activity only"],
])("a returning child can ask when %s starts first after %s", (first, previous) => {
  const h = setup();
  const threadId = "child";
  const activity = (turnId: string, kind: string) =>
    h.notify("item/started", {
      turnId,
      item: { id: kind, type: "subAgentActivity", kind, agentThreadId: threadId },
    });
  const start = (id: string, rootTurnId: string) =>
    h.notify("turn/started", { threadId, turn: { id, rootTurnId, status: "inProgress" } });
  activity("turn", "started");
  if (previous === "turn") {
    start("first", "turn");
    h.notify("turn/completed", {
      threadId,
      turn: { id: "first", rootTurnId: "turn", status: "completed" },
    });
  }
  activity("turn", "completed");
  h.notify("turn/completed", { turn: { id: "turn", status: "completed" } });
  h.mapping.turnStarting();
  h.mapping.turnStarted("next");
  if (first === "activity") activity("next", "started");
  start("first", "turn");
  h.ask(userInput, { threadId, turnId: "first", questions: [question] });
  expect(h.sent).toMatchObject([{ id: 1, error: {} }]);
  start("fresh", "next");
  if (first === "turn") activity("next", "started");
  h.ask(userInput, { threadId, turnId: "fresh", questions: [question] }, 2);
  expect(h.open()).toHaveLength(1);
  expect(h.prompt()).toMatchObject({ questions: [{ text: "From a subagent. Colour?" }] });
  h.answer({ kind: "question", answers: [{ chosen: ["Red"], written: null }] });
  expect(h.sent[1]).toEqual({ id: 2, result: { answers: { colour: { answers: ["Red"] } } } });
  expect(
    h.events.filter((e) => e.type === "item-added" && e.content.kind === "subagent"),
  ).toHaveLength(2);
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

test.each([{ thread_spawn: { parent_thread_id: "other", depth: 1 } }])(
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
