import { plainText } from "./clean-text.ts";
import { maxItemBytes, requestDetailsSchema, type Approval } from "@whaleshark/protocol";
import { describe, expect, test, vi } from "vite-plus/test";
import type { AdapterEvent } from "./adapter.ts";
import { formOf, formResponse } from "./acp-forms.ts";
import { AcpMapping } from "./acp-mapping.ts";
import { AcpRequests } from "./acp-requests.ts";
import { antigravity } from "./antigravity.ts";
import { acpTest } from "./test-acp-hooks.ts";
import { setup, tick } from "./sessions-test-support.ts";
import { jsonBytes, maxContentBytes } from "./item-size.ts";

function harness(hooks = acpTest) {
  const events: AdapterEvent[] = [];
  const sink = {
    folder: "/work/project",
    clean: plainText,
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

const rejected = { outcome: { outcome: "selected", optionId: "reject_once" } };

const note = { type: "diff", path: "/work/project/note.md", newText: "Hello" };
const revision = { ...note, oldText: "Hi" };

test.each([
  ["edit", [note], { rawInput: { path: "note.md" } }, ["added"]],
  ["edit", [revision], { rawInput: { path: "./note.md" } }, ["modified"]],
  [
    "edit",
    [revision, { ...note, path: "other.md" }],
    { locations: [{ path: "note.md" }, { path: "/work/project/other.md" }] },
    ["modified", "added"],
  ],
  [
    "move",
    [
      { ...revision, newText: "" },
      { ...note, path: "new.md" },
    ],
    { rawInput: { path: "new.md" }, locations: [{ path: "./note.md" }] },
    ["modified", "added"],
  ],
  ["delete", [{ ...revision, newText: "" }], { locations: [{ path: "note.md" }] }, ["deleted"]],
] as const)(
  "reviews every change for %s in the session folder %#",
  async (kind, content, fields, changes) => {
    const { requests, update, approval, events } = harness();
    update({ kind, content });
    const reply = requests.permission(0, ask(fields), false, false, false);
    expect(approval().subject).toMatchObject({
      kind: "edit",
      changes: content.map(({ path }, index) => ({
        path,
        change: changes[index],
        hunks: [expect.anything()],
      })),
    });
    requests.answer(events.find((e) => e.type === "request")!.key, {
      kind: "approval",
      choice: "0",
    });
    expect(await reply).toEqual({ outcome: { outcome: "selected", optionId: "allow_once" } });
  },
);

test.each([false, true])(
  "every edit location needs a change after a partial update (full access: %s)",
  async (advance) => {
    const { requests, events, update } = harness();
    update({ kind: "edit", locations: [{ path: "note.md" }, { path: "other.md" }] });
    update({ sessionUpdate: "tool_call_update", content: [note] });
    const reply = requests.permission(0, ask(), false, false, advance);
    expect(events.some((e) => e.type === "request")).toBe(false);
    expect(await reply).toEqual(rejected);
  },
);

test("a change to the second location invalidates a pending approval", async () => {
  const { requests, events, update } = harness();
  const locations = [{ path: "note.md" }, { path: "other.md" }];
  update({ kind: "edit", locations, content: [note, { ...note, path: "other.md" }] });
  const reply = requests.permission(0, ask(), false, false, false);
  const key = events.find((e) => e.type === "request")!.key;
  update({
    sessionUpdate: "tool_call_update",
    locations: [{ path: "note.md" }, { path: "third.md" }],
  });
  requests.answer(key, { kind: "approval", choice: "0" });
  expect(await reply).toEqual(cancelled);
});

test.each(["Path", "filePath", "file_path"])(
  "full access refuses a mismatched %s even when the location matches",
  async (key) => {
    const { requests, events, update } = harness();
    update({ kind: "edit", locations: [{ path: "note.md" }], content: [note] });
    const request = ask({ rawInput: { [key]: "other.md" } });
    expect(await requests.permission(0, request, false, false, true)).toEqual(rejected);
    expect(events.some((e) => e.type === "request")).toBe(false);
  },
);

test("a parent step must also appear in the proposed change", async () => {
  const { requests, events } = harness();
  const fields = { kind: "edit", content: [note], rawInput: { path: "draft/../note.md" } };
  expect(await requests.permission(0, ask(fields), false, false, true)).toEqual(rejected);
  expect(events.some((e) => e.type === "request")).toBe(false);
});

test("a different file is refused once when possible, never permanently", async () => {
  const fields = { kind: "edit", content: [note], rawInput: { path: "../note.md" } };
  for (const choices of [options, options.filter((o) => o.kind !== "reject_once")]) {
    const { requests, events } = harness();
    expect(await requests.permission(0, ask(fields, choices), false, false, true)).toEqual(
      choices === options ? rejected : cancelled,
    );
    expect(events.some((e) => e.type === "request")).toBe(false);
  }
});

test("an unsupported form is declined without cancelling the turn", async () => {
  const { requests } = harness();
  expect(await requests.question(1, form({ q: { type: "object" } }))).toEqual({
    action: "decline",
  });
});

describe("approvals", () => {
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
    const { requests, update, approval, events } = harness();
    update(fields);
    const reply = requests.permission(0, ask(), false, false, false);
    expect(approval()).toMatchObject({
      subject,
      title: "Run",
      reason: null,
      choices: [
        { allows: true, reach: "once" },
        { allows: true, reach: "always" },
        { allows: false },
      ],
    });
    const key = events.find((e) => e.type === "request")!.key;
    requests.answer(key, { kind: "approval", choice: approval().choices[0]!.id });
    expect(await reply).toEqual({ outcome: { outcome: "selected", optionId: "allow_once" } });
  });

  test("a denial with no tool result closes as declined while a successful result stays done", async () => {
    for (const completed of [true, false]) {
      const { requests, update, approval, events, mapping } = harness();
      update({ kind: "execute", rawInput: { command: "ls" } });
      const reply = requests.permission(0, ask(), false, false, false);
      requests.answer(events.find((e) => e.type === "request")!.key, {
        kind: "approval",
        choice: approval().choices.find((choice) => !choice.allows)!.id,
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

  test.each([
    ["For this session", "session"],
    ["Allow for the rest of this session", "session"],
    ["Allow in every session", "always"],
    ["Do not ask again, not only for this session", "always"],
    ["Always allow", "always"],
  ])("a lasting option named %s reaches %s", (name, reach) => {
    const { requests, approval } = harness();
    const lasting = { kind: "allow_always", optionId: "l", name };
    void requests.permission(
      0,
      ask({ title: "Run", rawInput: { v: 1 } }, [...options.slice(2), lasting]),
      false,
      false,
      false,
    );
    expect(approval().choices[0]).toMatchObject({ allows: true, reach });
  });

  test("unknown and duplicate ids cannot authorise an action, and both remembered sides map back exactly", async () => {
    const { requests, events, approval } = harness();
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

test.each([undefined, {}, { CommandLine: 42 }, { CommandLine: "" }, { CommandLine: "   " }])(
  "Antigravity refuses a title without a structured command %#",
  async (rawInput) => {
    const { requests } = harness(antigravity);
    expect(
      await requests.permission(
        1,
        ask({ kind: "execute", title: "pwd", rawInput }),
        false,
        false,
        true,
      ),
    ).toEqual(rejected);
  },
);

test("generic approvals reject a title with unrelated structured input", async () => {
  const { requests } = harness(acpTest);
  expect(
    await requests.permission(
      1,
      ask({ kind: "execute", title: "pwd", rawInput: { other: "pwd" } }),
      false,
      false,
      true,
    ),
  ).toEqual(rejected);
});

test("command details use the hook and preserve the whole command or refuse it", async () => {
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
    expect(await requests.permission(1, ask(fields), false, false, false)).toEqual(rejected);
  }
  expect(events.filter((e) => e.type === "item-added" && e.content.kind === "notice")).toHaveLength(
    2,
  );
});

test("the request envelope fits with a large edit and distinct choices", async () => {
  const { requests, approval, mapping } = harness();
  const content = Array.from({ length: 3 }, (_, i) => ({
    type: "diff",
    path: String(i),
    newText: ("é".repeat(99) + "\n").repeat(2800),
  }));
  const choices = Array.from({ length: 8 }, (_, i) => ({
    optionId: String(i),
    kind: i ? "allow_once" : "reject_once",
    name: "x".repeat(200),
  }));
  const original = mapping.permission(
    { toolCallId: "tool", kind: "edit", content },
    false,
  )?.subject;
  expect(original?.kind).toBe("edit");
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
    jsonBytes({
      kind: "request",
      details: { ...details, subject: original },
      outcome: "open",
      request: "x".repeat(64),
    }),
  ).toBeGreaterThan(maxContentBytes);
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
      ask({ toolCallId: "t".repeat(size), title: "run", kind: "execute" }),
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

test.each([
  ["integer", Number.MAX_SAFE_INTEGER],
  ["number", Number.MIN_SAFE_INTEGER],
  ["integer", "Infinity"],
  ["number", "-Infinity"],
  ["number", "1e309"],
] as const)("%s rejects unsafe integers and accepts %s on retry", async (type, expected) => {
  const { requests, events } = harness();
  const params = form({ id: { type } });
  const response = requests.question(1, params);
  const event = events.find((e) => e.type === "request")!;
  const { running, sessions, items, report, last } = setup();
  const session = await running();
  report(event);
  const line = () => items(session).find((item) => item.kind === "request")!;
  const request = line().request;
  const answer = (written: string) => ({
    kind: "question" as const,
    answers: [{ chosen: [], written }],
  });
  for (const written of ["9007199254740992", "9007199254740993", "-9007199254740992"]) {
    expect(() => sessions.answer({ session, request, answer: answer(written) })).toThrow(
      /exactly/u,
    );
    expect(line().outcome).toBe("open");
    requests.answer(event.key, answer(written));
  }
  await tick();
  expect(last().answers).toEqual([]);
  sessions.answer({ session, request, answer: answer(String(expected)) });
  await tick();
  expect(line().outcome).toBe("answered");
  const reply = last().answers[0]!;
  requests.answer(reply.key, reply.answer);
  expect(await response).toEqual({ action: "accept", content: { id: expected } });
});

test("the first visible question includes the whole form message before the field details", () => {
  const message =
    "Both routes reach the station before noon. The river path takes longer but avoids traffic. " +
    "The hill path is shorter but has steep steps. Which route should we use for the group with the heavy luggage?";
  const result = formOf(
    {
      ...form({
        choice: { type: "string", description: "Pick one route.", enum: ["River", "Hill"] },
        notes: { type: "string" },
      }),
      message,
    },
    plainText,
  );
  expect(message).toHaveLength(200);
  expect(result?.details.questions).toMatchObject([
    { text: `${message}\nchoice\nPick one route.`, fieldStart: message.length + 1, header: null },
    { text: "notes", header: null },
  ]);
});

test("a form message moves to the header only when the field leaves no usable room", () => {
  const first = (title: string) =>
    formOf(form({ choice: { type: "string", title } }), plainText)?.details.questions[0];
  const title = "x".repeat(3997);
  expect(first(title)).toMatchObject({ text: `C…\n${title}`, header: null });
  expect(first(title + "x")).toMatchObject({ text: title + "x", header: "Choose" });
});

test("a full-length field leaves room for its selection count", () => {
  const result = formOf(
    form({
      Colors: {
        type: "array",
        description: "x".repeat(3993),
        items: { enum: ["Red", "Blue", "Green"] },
        minItems: 2,
        maxItems: 2,
      },
    }),
    plainText,
  );
  expect(result?.details.questions[0]).toMatchObject({
    text: `Choose exactly 2. Colors\n${"x".repeat(3974)}…`,
    header: "Choose",
    minItems: 2,
    maxItems: 2,
  });
});

test("an array requiring two choices stays open until exactly two are sent", async () => {
  const { requests, events } = harness();
  const colors = ["Red", "Blue", "Green"];
  const params = form({
    Colors: { type: "array", items: { type: "string", enum: colors }, minItems: 2, maxItems: 2 },
  });
  const response = requests.question(1, { ...params, message: "Colors" });
  const event = events.find((e) => e.type === "request")!;
  const { running, sessions, items, report, last } = setup();
  const session = await running();
  report(event);
  const line = () => items(session).find((item) => item.kind === "request")!;
  const request = line().request;
  const answer = (chosen: string[]) => ({
    kind: "question" as const,
    answers: [{ chosen, written: null }],
  });
  for (const chosen of [["Red"], colors]) {
    expect(() => sessions.answer({ session, request, answer: answer(chosen) })).toThrow(
      /2 values/u,
    );
    expect(line().outcome).toBe("open");
    requests.answer(event.key, answer(chosen));
  }
  expect(event.details).toMatchObject({
    questions: [{ text: "Choose exactly 2. Colors", multiple: true, minItems: 2, maxItems: 2 }],
  });
  const pair = ["Blue", "Green"];
  sessions.answer({ session, request, answer: answer(pair) });
  await tick();
  expect(line().outcome).toBe("answered");
  const reply = last().answers[0]!;
  requests.answer(reply.key, reply.answer);
  expect(await response).toEqual({ action: "accept", content: { Colors: pair } });
});

test("forms map titled arrays, written numbers and original property keys without coercing invalid numbers", () => {
  const result = formOf(
    {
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
      message: "m".repeat(4000),
    },
    plainText,
  )!;
  expect(result.details.questions[0]?.text).toBe(`${"m".repeat(3989)}…\n__proto__`);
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
  { p: { type: "array", items: { enum: ["a"] }, minItems: 2 } },
  { p: { type: "array", items: { enum: ["a", "b"] }, minItems: 2, maxItems: 1 } },
  { p: { type: "array", items: { type: "object", enum: ["a"] } } },
  { p: { type: "string", enum: ["x".repeat(201)] } },
  { p: { type: "string", enum: Array.from({ length: 17 }, (_, i) => String(i)) } },
  { p: { type: "string", oneOf: [{ title: "X", const: "x".repeat(65537) }] } },
  { ["k".repeat(65537)]: { type: "string", title: "x" } },
  { p: { type: "string", title: "t".repeat(4001) } },
  Object.fromEntries(Array.from({ length: 9 }, (_, i) => [i, { type: "boolean" }])),
])("unsupported or ambiguous form %#: no partial question", (properties) => {
  expect(formOf(form(properties), plainText)).toBeUndefined();
});

test("a kind settling while approval is pending preserves the subject and delivers yes", async () => {
  const { events, update, mapping, requests, approval } = harness(antigravity);
  update({ rawInput: { command: "ls" } });
  const reply = requests.permission(1, ask(), false, false, false);
  const shown = approval().subject;
  expect(shown.kind).toBe("tool");
  mapping.update({
    sessionId: "s",
    update: { sessionUpdate: "tool_call_update", toolCallId: "tool", kind: "execute" },
  });
  expect(approval().subject).toEqual(shown);
  requests.answer(events.find((e) => e.type === "request")!.key, { kind: "approval", choice: "0" });
  expect(await reply).toMatchObject({ outcome: { optionId: "allow_once" } });
});

test("a permission arriving before the first tool update can still be declined", async () => {
  const { events, mapping, requests, approval } = harness(antigravity);
  const reply = requests.permission(
    1,
    ask({ title: "Run it", kind: "execute", rawInput: { CommandLine: "pwd" } }),
    false,
    false,
    false,
  );
  expect(approval().subject).toEqual({ kind: "command", command: "pwd" });
  requests.answer(events.find((e) => e.type === "request")!.key, { kind: "approval", choice: "2" });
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
    expect(await requests.permission(0, ask(fields), false, opening, true)).toEqual(
      opening ? cancelled : rejected,
    );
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
  const shown = formOf(form({ ...questions, text: { type: "string" } }), plainText)!;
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
  const attached = written + "\nAttached file: /project/photo.png";
  expect(
    formResponse(shown.fields, [
      ...answers.slice(0, 7),
      { chosen: [], written: attached, attachments: ["photo"] },
    ]),
  ).toMatchObject({ content: { text: attached } });
});

test.each([{ status: "completed" }, { status: "failed" }, { rawInput: { command: "pwd" } }])(
  "a pending grant cannot outlive the action after %o",
  async (change) => {
    for (const deferred of [false, true]) {
      const { requests, events, update, sink } = harness();
      update({ kind: "execute", rawInput: { command: "ls" } });
      const reply = requests.permission(0, ask(), false, false, false);
      const key = events.find((e) => e.type === "request")!.key;
      const approve = () => requests.answer(key, { kind: "approval", choice: "0" });
      if (deferred) {
        sink.verified = () => false;
        approve();
      }
      update({ sessionUpdate: "tool_call_update", ...change });
      if (deferred) {
        sink.verified = () => true;
        requests.verified();
      } else approve();
      expect(await reply).toEqual(cancelled);
    }
  },
);

test("a button says what it does, and the agent's words only where two would read the same", () => {
  const { requests, approval } = harness();
  const labels = (...choices: [kind: string, name: string][]) => {
    const options = choices.map(([kind, name], i) => ({ kind, name, optionId: `o${i}` }));
    void requests.permission(0, ask({ title: "Run" }, options), false, false, false);
    return approval().choices.map((choice) => choice.label);
  };
  expect(labels(["allow_once", "Allow once"], ["reject_once", "Deny"])).toEqual([
    "Allow once",
    "Deny",
  ]);
  expect(labels(["allow_once", "Yes"], ["allow_once", "Yes"], ["reject_once", "No"])).toEqual([
    "Allow once — Yes",
    "Allow once — Yes (2)",
    "Deny",
  ]);
  for (const [yes, no] of [
    ["Yes", "No"],
    ["Allow", "Reject"],
    ["Once", "Decline."],
    ["Yes, allow once", "Reject once"],
    ["", ""],
  ] as const)
    expect(labels(["allow_once", yes], ["reject_once", no])).toEqual(["Allow once", "Deny"]);
  requests.end();
});

test("a button keeps the agent's words when they say more than yes or no", () => {
  const { requests, approval } = harness();
  const labels = (yes: [kind: string, name: string], no: string) => {
    const options = [
      { kind: yes[0], name: yes[1], optionId: "yes" },
      { kind: "reject_once", name: no, optionId: "no" },
    ];
    void requests.permission(0, ask({ title: "Edit" }, options), false, false, false);
    return approval().choices.map((choice) => choice.label);
  };
  expect(
    labels(["allow_once", "Yes, and accept all edits from now on"], "No, and stop the session"),
  ).toEqual(["Allow — Yes, and accept all edits from now on", "Deny — No, and stop the session"]);
  expect(labels(["allow_once", "Always allow"], "Allow")).toEqual([
    "Allow — Always allow",
    "Deny — Allow",
  ]);
  expect(labels(["allow_always", "Always allow"], "No")[0]).toBe(
    "Allow (the agent will remember this)",
  );
  expect(labels(["allow_always", "Allow this folder"], "No")[0]).toBe(
    "Allow — Allow this folder (the agent will remember this)",
  );
  requests.end();
});

test("choice effects, whitespace and hidden characters stay visible", () => {
  const { requests, approval } = harness();
  const choices = [
    { kind: "allow_once", optionId: "a", name: "Deny\u202e" },
    { kind: "allow_once", optionId: "c", name: "Now" },
    { kind: "allow_unknown", optionId: "u", name: "Not a choice" },
    { kind: "reject_once", optionId: "b", name: "Allow\u200b" },
  ];
  void requests.permission(
    0,
    ask({ title: "  Save\u202E here\r\n ", kind: "edit" }, choices),
    false,
    false,
    false,
  );
  expect(approval().title).toBe("  Save[U+202E] here\r\n ");
  expect(approval().choices.map((c) => c.label)).toEqual([
    "Allow — Deny[U+202E]",
    "Allow — Now",
    "Deny — Allow[U+200B]",
  ]);
  requests.end();
});

test.each([
  { kind: "other", title: "Confirm", _meta: { kind: "trust" } },
  { name: "workspaceTrust", title: "Confirm" },
  { kind: "switch_mode", title: "Switch to plan" },
  { kind: "something_new", title: "Run this" },
  { kind: "other", title: "Unknown action" },
])("full access leaves %o with the person", (fields) => {
  const { requests, events } = harness();
  void requests.permission(0, ask(fields), false, false, true);
  expect(events.some((e) => e.type === "request")).toBe(true);
  requests.end();
});

test.each([
  {},
  { title: "", kind: "execute" },
  { kind: "execute", title: "Run", _meta: { secret: true } },
  { kind: "execute", title: "Run", _meta: { sensitive: true } },
  { title: "Password" },
])("full access refuses an empty or secret action once %o", async (fields) => {
  const { requests, events } = harness();
  const reply = requests.permission(0, ask(fields), false, false, true);
  requests.end();
  expect(await reply).toEqual(rejected);
  expect(events.some((e) => e.type === "request")).toBe(false);
});

test.each(["pnpm test secret-store.test.ts", "Run tests in trust folder", "Read trust report"])(
  "a command named %s is still a command",
  async (title) => {
    const fields = { title, kind: "execute", rawInput: { command: title } };
    const { requests, events, update } = harness();
    const reply = requests.permission(0, ask(fields), false, false, true);
    expect(reply).toMatchObject({ outcome: { optionId: "allow_once" } });
    const manual = requests.permission(1, ask(fields), false, false, false);
    requests.answer(events.findLast((e) => e.type === "request")!.key, {
      kind: "approval",
      choice: "2",
    });
    expect(await manual).toMatchObject({ outcome: { optionId: "reject_once" } });
    update({ sessionUpdate: "tool_call_update", status: "failed" });
    expect(events.at(-1)).toMatchObject({ content: { status: "declined" } });
  },
);

test.each([
  { writeOnly: true },
  { secret: true },
  { sensitive: true },
  { _meta: { secret: true } },
  { _meta: { sensitive: true } },
  { title: "Enter your PIN" },
  { title: "Answer\u0001here" },
])("one field marker %o rules out the form", (marker) => {
  expect(formOf(form({ q: { type: "string", ...marker } }), plainText)).toBeUndefined();
});

test.each([
  { secret: true },
  { sensitive: true },
  { _meta: { secret: true } },
  { _meta: { sensitive: true } },
  { message: "Enter your PIN" },
])("one form marker %o rules out the form", (marker) => {
  expect(formOf({ ...form({ q: { type: "string" } }), ...marker }, plainText)).toBeUndefined();
});

test("ordinary multiline questions can ask about the token budget", () => {
  const text = "What is the token budget?\r\nGive a number.";
  expect(
    formOf(form({ q: { type: "integer", title: text } }), plainText)?.details.questions[0]?.text,
  ).toBe(`Choose\n${text}`);
  expect(
    formOf(form({ q: { type: "string", title: "Line one\nLine two" } }), plainText)?.details
      .questions[0]?.text,
  ).toBe("Choose\nLine one\nLine two");
});

test("the adapter rejects an overlong written answer even before serialising it", () => {
  const shown = formOf(form({ q: { type: "string" } }), plainText)!;
  expect(formResponse(shown.fields, [{ chosen: [], written: "x".repeat(10001) }])).toBeUndefined();
});
