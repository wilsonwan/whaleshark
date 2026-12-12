import { maxItemBytes, requestDetailsSchema, type Approval } from "@whaleshark/protocol";
import { describe, expect, test, vi } from "vite-plus/test";
import type { AdapterEvent } from "./adapter.ts";
import { formOf, formResponse } from "./acp-forms.ts";
import { AcpMapping } from "./acp-mapping.ts";
import { AcpRequests } from "./acp-requests.ts";
import { antigravity } from "./antigravity.ts";
import { acpTest } from "./test-acp-hooks.ts";
import { jsonBytes, maxContentBytes } from "./item-size.ts";

function harness(hooks = acpTest) {
  const events: AdapterEvent[] = [];
  const sink = {
    name: hooks.name,
    log: vi.fn(),
    drop: vi.fn(),
    report: (e: AdapterEvent) => events.push(e),
    overflow: vi.fn(() => requests.end()),
    verified: () => true,
  };
  const mapping = new AcpMapping(hooks, sink);
  const requests = new AcpRequests(sink, mapping);
  mapping.setSession("s");
  mapping.beginTurn();
  const update = (fields: object) =>
    mapping.update({
      sessionId: "s",
      update: { sessionUpdate: "tool_call", toolCallId: "tool", title: "Run", ...fields },
    });
  const approval = () => {
    const event = events.findLast((e) => e.type === "request");
    const details = requestDetailsSchema.parse(event?.details);
    expect(details.kind).toBe("approval");
    return details as Approval;
  };
  return { events, sink, mapping, requests, update, approval };
}

const options = ["allow_once", "allow_always", "reject_always", "reject_once"].map((kind) => ({
  kind,
  name: "Allow",
  optionId: kind,
}));
const ask = (fields: object = {}, choices = options) => ({
  toolCall: { toolCallId: "tool", ...fields },
  options: choices,
});
const form = (properties: object) => ({
  mode: "form",
  message: "Choose",
  requestedSchema: { type: "object", properties },
});
const cancelled = { outcome: { outcome: "cancelled" } };

describe.each([antigravity, acpTest])("$name approvals", (hooks) => {
  test.each([
    [
      { kind: "execute", rawInput: { command: ["echo", "hello"] } },
      { kind: "command", command: "echo hello" },
    ],
    [
      { kind: "edit", rawInput: { path: "new" } },
      { kind: "tool", name: "Run", input: '{"path":"new"}' },
    ],
    [
      { kind: "edit", content: [{ type: "diff", path: "a", newText: "x" }] },
      { kind: "edit", changes: [{ path: "a" }] },
    ],
    [
      { kind: "read", locations: [{ path: "README" }] },
      { kind: "tool", name: "Run", input: '{"path":"README"}' },
    ],
    [
      { kind: "search", rawInput: { pattern: "a" } },
      { kind: "tool", input: '{"pattern":"a"}' },
    ],
    [
      { kind: "fetch", rawInput: { url: "https://example.invalid" } },
      { kind: "tool", input: '{"url":"https://example.invalid"}' },
    ],
    [
      { kind: "other", name: "helper" },
      { kind: "tool", name: "helper", input: null },
    ],
  ])("merges a %o with the pending call", async (fields, subject) => {
    const { requests, update, approval, events } = harness(hooks);
    update(fields);
    const reply = requests.permission(0, ask(), false, false, false);
    expect(approval()).toMatchObject({
      subject,
      title: "Run",
      reason: null,
      choices: [{ allows: true }, { allows: false }],
    });
    const key = events.find((e) => e.type === "request")!.key;
    requests.answer(key, { kind: "approval", choice: approval().choices[0]!.id });
    expect(await reply).toEqual({ outcome: { outcome: "selected", optionId: "allow_once" } });
  });

  test("a denial with no tool result closes as declined while a successful result stays done", async () => {
    for (const completed of [true, false]) {
      const { requests, update, approval, events, mapping } = harness(hooks);
      update({ kind: "execute", rawInput: { command: "ls" } });
      const reply = requests.permission(0, ask(), false, false, false);
      requests.answer(events.find((e) => e.type === "request")!.key, {
        kind: "approval",
        choice: approval().choices[1]!.id,
      });
      expect(await reply).toMatchObject({ outcome: { optionId: "reject_once" } });
      if (completed) update({ sessionUpdate: "tool_call_update", status: "completed" });
      mapping.endTurn({ outcome: "done" });
      expect(events.at(-2)).toMatchObject({
        type: "item-changed",
        content: { status: completed ? "done" : "declined" },
      });
    }
  });

  test("unknown and duplicate ids cannot authorise an action, and both remembered sides map back exactly", async () => {
    const { requests, events, approval } = harness(hooks);
    const long = "a".repeat(1024);
    const choices = [
      { optionId: "d", kind: "allow_once", name: "Deny" },
      { optionId: "d", kind: "unknown", name: "Yes" },
      { optionId: "", kind: "reject_once", name: "No" },
      ...["allow_always", "reject_always"].map((kind) => ({
        optionId: kind === "allow_always" ? long : "deny",
        kind,
        name: "n".repeat(101),
      })),
    ];
    for (const i of [0, 1]) {
      const reply = requests.permission(
        i,
        ask({ title: "x".repeat(250), rawInput: { v: 1 } }, choices),
        false,
        false,
        false,
      );
      const { title, choices: shown } = approval();
      expect(title).toHaveLength(200);
      expect(shown).toHaveLength(2);
      expect(shown[i]!.label).toHaveLength(100);
      expect(shown[i]!.label).toMatch(/ \(the agent will remember this\)$/u);
      requests.answer(events.findLast((e) => e.type === "request")!.key, {
        kind: "approval",
        choice: shown[i]!.id,
      });
      expect(await reply).toMatchObject({ outcome: { optionId: i === 0 ? long : "deny" } });
    }
  });
});

test("command details use the hook and preserve the whole command or cancel", async () => {
  const { requests, update, approval, events } = harness(antigravity);
  update({ kind: "execute", rawInput: { CommandLine: "echo hello" } });
  const reply = requests.permission(0, ask({ title: "" }), false, false, false);
  expect(approval()).toMatchObject({
    title: "Run a tool",
    subject: { kind: "command", command: "echo hello" },
  });
  requests.end();
  expect(await reply).toEqual(cancelled);
  for (const fields of [
    { rawInput: { command: "x".repeat(65537) } },
    { title: "", rawInput: null },
  ]) {
    expect(await requests.permission(1, ask(fields), false, false, false)).toEqual(cancelled);
  }
  expect(events.filter((e) => e.type === "item-added" && e.content.kind === "notice")).toHaveLength(
    2,
  );
});

test("the request envelope fits with a large edit and distinct choices", async () => {
  const { requests, approval } = harness();
  const content = Array.from({ length: 3 }, (_, i) => ({
    type: "diff",
    path: String(i),
    newText: "é".repeat(280000),
  }));
  const choices = Array.from({ length: 8 }, (_, i) => ({
    optionId: String(i),
    kind: i ? "allow_once" : "reject_once",
    name: "x".repeat(200),
  }));
  const reply = requests.permission(
    1,
    ask({ kind: "edit", content }, choices),
    false,
    false,
    false,
  );
  const details = approval();
  expect(new Set(details.choices.map((c) => c.label)).size).toBe(8);
  expect(
    jsonBytes({ kind: "request", details, outcome: "open", request: "x".repeat(64) }),
  ).toBeLessThanOrEqual(maxContentBytes);
  requests.end();
  expect(await reply).toEqual(cancelled);
});

test("child, tool and option ids have separate limits", async () => {
  const { requests } = harness();
  for (let i = 1; i <= 65; i++) requests.child(String(i));
  expect(requests.hasChild("64")).toBe(true);
  expect(requests.hasChild("65")).toBe(false);
  for (const size of [0, 256, 257]) {
    const response = await requests.permission(
      1,
      ask({ toolCallId: "t".repeat(size), title: "run" }),
      false,
      false,
      true,
    );
    expect(response.outcome.outcome).toBe(size === 256 ? "selected" : "cancelled");
  }
  requests.end();
  expect(requests.hasChild("64")).toBe(false);
});

test("retained JSON counts keys and values, releases slots and cancels all calls on overflow", async () => {
  const { requests, events, sink } = harness();
  const large = "é".repeat(65536);
  const property = { type: "string", title: "Label", oneOf: [{ title: "A", const: large }] };
  const question = form({ [large]: property });
  const pending = Array.from({ length: 16 }, (_, i) =>
    Promise.resolve(requests.question(i, question)),
  );
  requests.withdraw(0);
  requests.withdraw(0);
  expect(await pending[0]).toEqual({ action: "cancel" });
  expect(events.filter((e) => e.type === "request-withdrawn")).toHaveLength(1);
  const key = events.find((e) => e.type === "request")!.key;
  requests.answer(key, { kind: "question", answers: null });
  const again = requests.question(0, question);
  expect(sink.overflow).not.toHaveBeenCalled();
  requests.answer(events.findLast((e) => e.type === "request")!.key, {
    kind: "question",
    answers: [{ chosen: ["A"], written: null }],
  });
  expect(await again).toEqual({ action: "accept", content: { [large]: large } });
  const huge = Object.fromEntries(
    Array.from({ length: 5 }, (_, i) => [String(i) + large.slice(1), property]),
  );
  expect(jsonBytes(huge)).toBeGreaterThan(maxItemBytes);
  expect(await requests.question("x", form(huge))).toEqual({ action: "cancel" });
  expect(sink.overflow).toHaveBeenCalledOnce();
  expect(await Promise.all(pending)).toEqual(Array(16).fill({ action: "cancel" }));
});

test("forms map titled arrays, written numbers and original property keys without coercing invalid numbers", () => {
  const result = formOf({
    ...form({
      ["__proto__"]: {
        type: "array",
        items: {
          anyOf: [
            { const: "r", title: "Red" },
            { const: "b", title: "Blue" },
          ],
        },
      },
      n: { type: "integer" },
      x: { type: "number" },
      ok: { type: "boolean" },
      single: { type: "string", enum: ["one"] },
    }),
    message: "m".repeat(101),
  })!;
  expect(result.details.questions[0]?.header).toHaveLength(100);
  expect(
    formResponse(result.fields, [
      { chosen: ["Blue", "Red"], written: null },
      { chosen: [], written: "43" },
      { chosen: [], written: "no" },
      { chosen: ["Yes"], written: null },
      { chosen: ["one"], written: null },
    ]),
  ).toEqual({
    action: "accept",
    content: { ["__proto__"]: ["b", "r"], n: 43, x: "no", ok: true, single: "one" },
  });
});

test.each([
  {},
  { p: { type: "string", format: "password" } },
  { token: { type: "string", writeOnly: true } },
  { p: { type: "string", enum: ["x", "x"] } },
  {
    p: {
      type: "string",
      oneOf: [
        { title: "X", const: "x" },
        { title: "X", const: "y" },
      ],
    },
  },
  { p: { type: "string", enum: ["x"], oneOf: [{ title: "X", const: "x" }] } },
  { p: { type: "array", items: {} } },
  { p: { type: "array", items: { type: "object", enum: ["a"] } } },
  { p: { type: "string", enum: ["x".repeat(201)] } },
  { p: { type: "string", enum: Array.from({ length: 17 }, (_, i) => String(i)) } },
  { p: { type: "string", oneOf: [{ title: "X", const: "x".repeat(65537) }] } },
  { ["k".repeat(65537)]: { type: "string", title: "x" } },
  { p: { type: "string", title: "t".repeat(4001) } },
  Object.fromEntries(Array.from({ length: 9 }, (_, i) => [i, { type: "boolean" }])),
])("unsupported or ambiguous form %#: no partial question", (properties) => {
  expect(formOf(form(properties))).toBeUndefined();
});

test("a permission arriving before the first tool update can still be declined", async () => {
  const { events, mapping, requests, approval } = harness(antigravity);
  const reply = requests.permission(
    1,
    ask({ title: "Run it", rawInput: { CommandLine: "pwd" } }),
    false,
    false,
    false,
  );
  expect(approval().subject).toEqual({ kind: "command", command: "pwd" });
  requests.answer(events.find((e) => e.type === "request")!.key, { kind: "approval", choice: "1" });
  expect(await reply).toMatchObject({ outcome: { optionId: "reject_once" } });
  mapping.endTurn({ outcome: "done" });
  expect(events.at(-2)).toMatchObject({
    type: "item-changed",
    content: { status: "declined", tool: { kind: "command", command: "pwd" } },
  });
});

test("a secret or an ordinary tool at open never receives advance permission", async () => {
  const { requests, sink, events } = harness();
  for (const [fields, opening] of [
    [{ kind: "secret", title: "Provide a password" }, false],
    [{ kind: "execute", title: "Trust this folder?" }, true],
  ] as const) {
    expect(await requests.permission(0, ask(fields), false, opening, true)).toEqual(cancelled);
  }
  expect(events).toEqual([]);
  expect(sink.log).not.toHaveBeenCalled();
});

test("the maximum form accepts exact labels, properties and written answers", () => {
  const values = Array.from({ length: 16 }, (_, i) => String(i).padStart(200, "x"));
  const questions = Object.fromEntries(
    Array.from({ length: 7 }, (_, i) => [
      String(i),
      { title: "T".repeat(4000), type: "string", enum: values },
    ]),
  );
  const shown = formOf(form({ ...questions, text: { type: "string" } }))!;
  expect(shown.details.questions).toHaveLength(8);
  expect(shown.details.questions[0]!.options).toHaveLength(16);
  const written = "t".repeat(10000);
  const answers = [
    ...Array.from({ length: 7 }, () => ({ chosen: [values[15]!], written: null })),
    { chosen: [], written },
  ];
  expect(formResponse(shown.fields, answers)).toMatchObject({
    action: "accept",
    content: { "0": values[15], text: written },
  });
  expect(formResponse(shown.fields, answers.slice(1))).toBeUndefined();
});
