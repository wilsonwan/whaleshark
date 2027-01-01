import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vite-plus/test";
import { fixture } from "./pi-fixture.ts";

const vision = { provider: "example", id: "vision", name: "Vision", input: ["image"] };
const reason = { provider: "other", id: "reason", name: "Reason" };
const plain = { provider: "example", id: "plain", name: "Plain" };
const initial = { sessionId: "ref", model: vision, thinkingLevel: "medium" };
const selected = { sessionId: "ref", model: reason, thinkingLevel: "high" };

function running() {
  const f = fixture();
  f.pi.start("text");
  f.reply(0, initial);
  f.reply(1, { disposition: "started" });
  f.reply(2, initial);
  return f;
}

type Run = ReturnType<typeof running>;

async function confirm({ reply }: Run, index: number, state: typeof selected) {
  reply(index, state.model);
  await Promise.resolve();
  reply(index + 1);
  await Promise.resolve();
  reply(index + 2, state);
}

test("a level event after the state reply is the level restored on refusal", async () => {
  const f = running();
  const first = f.pi.setModel("other/reason", "high");
  f.reply(3, reason);
  await Promise.resolve();
  f.reply(4);
  await Promise.resolve();
  f.reply(5, selected);
  f.send({ type: "thinking_level_changed", level: "low" });
  expect(await first).toEqual({ outcome: "switched" });
  const second = f.pi.setModel("example/plain", "off");
  f.reply(6, plain);
  await Promise.resolve();
  f.reply(7, {}, { success: false, error: "refused" });
  await Promise.resolve();
  await Promise.resolve();
  f.reply(8, reason);
  await Promise.resolve();
  expect(f.commands[9]).toMatchObject({ type: "set_thinking_level", level: "low" });
  f.reply(9);
  await Promise.resolve();
  f.reply(10, { ...selected, thinkingLevel: "low" });
  expect(await second).toMatchObject({ outcome: "refused" });
});

test.each([
  { ...selected, thinkingLevel: "low" },
  { ...selected, model: plain },
])(
  "a final state of $model.id $thinkingLevel refuses the switch and restores the original pair",
  async (state) => {
    const f = running();
    const result = f.pi.setModel("other/reason", "high");
    f.reply(3, reason);
    await Promise.resolve();
    f.reply(4);
    await Promise.resolve();
    f.reply(5, state);
    await Promise.resolve();
    await Promise.resolve();
    expect(f.commands[6]).toMatchObject({ type: "set_model", modelId: "vision" });
    await confirm(f, 6, initial);
    expect(await result).toMatchObject({ outcome: "refused" });
  },
);

test.each(["steer", "prompt", "rollback"])(
  "image input waits for the effective model during %s",
  async (path) => {
    const folder = mkdtempSync(join(tmpdir(), "pi-image-"));
    const image = {
      name: "img",
      kind: "image",
      mediaType: "image/png",
      size: 1,
      path: join(folder, "img"),
    } as const;
    try {
      writeFileSync(image.path, "x");
      const f = running();
      const change = f.pi.setModel("example/plain", "off");
      if (path === "prompt") {
        f.settle();
        f.pi.start("image", [image]);
      } else f.pi.steer("img", "image", [image]);
      expect(f.commands).toHaveLength(4);
      if (path === "rollback") {
        f.reply(3, plain);
        await Promise.resolve();
        f.reply(4, {}, { success: false, error: "refused" });
        await Promise.resolve();
        await Promise.resolve();
        f.reply(5, vision);
        await Promise.resolve();
        expect(f.commands.map((c) => c.type).slice(4)).toEqual([
          "set_thinking_level",
          "set_model",
          "set_thinking_level",
        ]);
        f.reply(6);
        await Promise.resolve();
        f.reply(7, initial);
        expect(await change).toMatchObject({ outcome: "refused" });
        expect(f.commands[8]).toMatchObject({ type: "steer", images: [{ data: "eA==" }] });
      } else {
        await confirm(f, 3, { ...selected, model: plain, thinkingLevel: "off" });
        expect(await change).toEqual({ outcome: "switched" });
        expect(f.commands).toHaveLength(6);
        const error = "The model this Pi session uses does not take images.";
        if (path === "prompt") expect(f.events.at(-1)).toMatchObject({ outcome: "failed", error });
        else expect(f.logs).toContain(error);
      }
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  },
);

test.each(["pending", "unrelated", "cleared"])(
  "a stopped %s steer permits reuse only with proof of clearance",
  (mode) => {
    const f = running();
    f.pi.steer("key", "original", []);
    if (mode !== "pending") f.reply(3, { disposition: "queued" });
    f.pi.interrupt();
    f.reply(4, {
      steering: mode === "pending" ? [] : [mode === "cleared" ? "original" : "other"],
      followUp: [],
    });
    if (mode === "pending") f.reply(3, { disposition: "queued" });
    f.settle(true);
    expect(f.events.slice(1)).toEqual([
      { type: "message-pending", key: "key", pending: true },
      ...(mode === "cleared" ? [{ type: "message-pending", key: "key", pending: false }] : []),
      expect.objectContaining({ type: "usage", totalsOnly: true }),
      { type: "turn-ended", outcome: "interrupted" },
    ]);
    expect(f.closed()).toBe(mode === "cleared" ? 0 : 1);
  },
);

function steering() {
  const f = running();
  f.pi.steer("key", "text", []);
  const user = (content: string) =>
    f.send({ type: "message_start", message: { role: "user", content } });
  const queue = (...entries: string[]) => f.send({ type: "queue_update", steering: entries });
  const taken = () => f.events.filter((e) => e.type === "message-taken");
  return { ...f, user, queue, taken };
}

test("the first user message never acknowledges an identical steer", () => {
  const f = steering();
  f.reply(3, { disposition: "queued" });
  f.user("text");
  expect(f.taken()).toEqual([]);
  f.user("text");
  expect(f.taken()).toEqual([{ type: "message-taken", key: "key" }]);
});

test("a steer still in the populated queue cannot have been consumed", () => {
  const f = steering();
  f.user("text");
  f.queue("text");
  f.reply(3, { disposition: "queued" });
  f.user("text");
  expect(f.taken()).toEqual([]);
  f.queue();
  f.user("text");
  expect(f.taken()).toHaveLength(1);
});

test.each(["text", "other"])(
  "a remaining unrelated queue entry cannot acknowledge or hide a steer on %s",
  (echo) => {
    const f = steering();
    f.user("text");
    f.reply(3, { disposition: "queued" });
    f.queue("text");
    f.queue("text", "other");
    f.queue("other");
    if (echo === "other") f.queue();
    f.user(echo);
    expect(f.taken()).toHaveLength(echo === "text" ? 1 : 0);
    f.queue();
    f.user("text");
    expect(f.taken()).toEqual([{ type: "message-taken", key: "key" }]);
  },
);

test("a queue expansion invalidates an earlier unrelated echo", () => {
  const f = steering();
  f.user("text");
  f.user("text");
  f.queue("expanded");
  f.queue();
  f.reply(3, { disposition: "queued" });
  expect(f.taken()).toEqual([]);
  f.user("expanded");
  expect(f.taken()).toHaveLength(1);
});

test("a resumed extension steer waits for the process command list", () => {
  const f = fixture("ref", true);
  f.pi.start("text");
  f.reply(0);
  f.reply(2, { disposition: "started" });
  f.reply(3);
  f.pi.steer("key", "/example arg", []);
  f.pi.steer("next", "/quick", []);
  expect(f.commands).toHaveLength(4);
  f.reply(1, {
    commands: [
      { name: "example", source: "extension" },
      { name: "quick", source: "prompt" },
    ],
  });
  expect(f.commands.slice(4)).toMatchObject([{ type: "steer", message: "/quick" }]);
  f.reply(4, { disposition: "handled" });
  expect(f.events.filter((e) => e.type === "message-taken")).toEqual([
    { type: "message-taken", key: "next" },
  ]);
});

test("a terminal manual event starts a deadline for the missing reply", () => {
  const f = fixture();
  f.pi.compact();
  f.reply(0);
  f.clock.advance(30001);
  expect(f.closed()).toBe(0);
  f.send({ type: "compaction_end", reason: "manual" });
  f.reply(2, { contextUsage: null });
  f.clock.advance(29999);
  expect(f.closed()).toBe(0);
  f.clock.advance(1);
  expect(f.closed()).toBe(1);
  expect(f.events.at(-1)).toMatchObject({ outcome: "failed" });
});

test("a queue already holding another message identifies the newly appended expansion", () => {
  const f = running();
  const queue = (...values: string[]) => f.send({ type: "queue_update", steering: values });
  const user = (content: string) =>
    f.send({ type: "message_start", message: { role: "user", content } });
  user("text");
  queue("earlier");
  f.pi.steer("key", "original", []);
  f.reply(3, { disposition: "queued" });
  queue("earlier", "expanded");
  queue("earlier");
  queue();
  user("earlier");
  expect(f.events.slice(1)).toEqual([{ type: "message-pending", key: "key", pending: true }]);
  user("expanded");
  expect(f.events.slice(2)).toEqual([{ type: "message-taken", key: "key" }]);
});

test.each(["set_model", "set_thinking_level", "get_state"])(
  "a superseded %s reply cannot advance an old switch",
  async (stage) => {
    const f = running();
    const first = f.pi.setModel("other/reason", "high");
    if (stage !== "set_model") {
      f.reply(3, reason);
      await Promise.resolve();
      if (stage === "get_state") {
        f.reply(4);
        await Promise.resolve();
      }
    }
    f.clock.advance(10000);
    const start = f.commands.length;
    const second = f.pi.setModel("example/plain", "off");
    await confirm(f, start, { ...selected, model: plain, thinkingLevel: "off" });
    expect(await second).toEqual({ outcome: "switched" });
    f.reply(
      start - 1,
      stage === "set_model" ? reason : stage === "get_state" ? selected : undefined,
    );
    await Promise.resolve();
    expect(f.commands).toHaveLength(start + 3);
    expect(await first).toMatchObject({ outcome: "refused" });
    f.send({
      type: "message_update",
      assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "ok" },
    });
    expect(f.events.at(-1)).toMatchObject({ content: { model: "Plain" } });
  },
);

test.each([
  ["Model not found: other/reason", true],
  ["Model refused", undefined],
])("a refusal %j tells whether this Pi lacks the model", async (error, unlisted) => {
  const f = running();
  const change = f.pi.setModel("other/reason", "high");
  f.reply(f.commands.length - 1, undefined, { success: false, error });
  expect(await change).toEqual({ outcome: "refused", text: error, unlisted });
});

test("the manual reply keeps figures, failure details and cancellation supplied only by the event", () => {
  const f = fixture();
  f.pi.compact();
  f.reply(0);
  f.send({ type: "compaction_end", reason: "manual", result: { tokensBefore: 22 } });
  f.reply(1, { estimatedTokensAfter: 11 });
  f.reply(2, {});
  expect(f.events[1]).toMatchObject({
    content: { status: "done", tokensBefore: 22, tokensAfter: 11 },
  });
  f.pi.compact();
  f.send({ type: "compaction_end", reason: "manual", errorMessage: "no room" });
  f.reply(3, {}, { success: false, error: "failed" });
  f.reply(4, {});
  expect(f.events[2]).toMatchObject({ type: "usage", totalsOnly: true });
  expect(f.events[5]).toMatchObject({ content: { status: "failed", error: "no room" } });
  f.pi.compact();
  f.send({ type: "compaction_end", reason: "manual", aborted: true });
  f.reply(5, {}, { success: false, error: "aborted" });
  f.reply(6, {});
  expect(f.events.slice(8)).toMatchObject([
    { content: { status: "cancelled" } },
    { outcome: "interrupted" },
  ]);
});

const input = {
  type: "extension_ui_request",
  method: "input",
  id: "q",
  title: "Name",
  timeout: 1000,
};
const written = { chosen: [], written: "blue" };
const cancellation = { type: "extension_ui_response", id: "q", cancelled: true };

function ask(f: Run, fields: Record<string, unknown> = {}) {
  f.send({ ...input, ...fields });
  const request = f.events.at(-1);
  if (request?.type !== "request") throw new Error("Expected a question");
  return request;
}

test.each([
  {
    fields: { method: "select", options: ["Blue", "Green"] },
    text: "Name",
    labels: ["Blue", "Green"],
    chosen: "Green",
    response: { value: "Green" },
  },
  {
    fields: { method: "confirm", message: "Continue?" },
    text: "Name\nContinue?",
    labels: ["Yes", "No"],
    chosen: "Yes",
    response: { confirmed: true },
  },
  {
    fields: { method: "confirm" },
    text: "Name",
    labels: ["Yes", "No"],
    chosen: "No",
    response: { confirmed: false },
  },
  {
    fields: { method: "input", placeholder: "Hint" },
    text: "Name",
    labels: ["Send empty answer"],
    response: { value: "blue" },
  },
  {
    fields: { method: "input" },
    text: "Name",
    labels: ["Send empty answer"],
    chosen: "Send empty answer",
    response: { value: "" },
  },
  {
    fields: { method: "editor", prefill: "Old text", timeout: undefined },
    text: "Name\nOld text",
    labels: [],
    response: { value: "blue" },
  },
])(
  "a person can answer or dismiss $fields.method",
  ({ fields, text, labels, chosen, response }) => {
    const f = running();
    const request = ask(f, fields);
    expect(request).toEqual({
      type: "request",
      key: expect.any(String),
      personOnly: true,
      details: {
        kind: "question",
        questions: [
          {
            text,
            piDialog: {
              method: fields.method,
              titleLength: 4,
              ...(fields.placeholder && { placeholder: "Hint" }),
            },
            header: null,
            options: labels.map((label) => ({ label, description: null })),
            multiple: false,
            written: fields.method === "input" || fields.method === "editor",
          },
        ],
      },
    });
    expect(f.commands).toHaveLength(3);
    const answer = chosen ? { chosen: [chosen], written: null } : written;
    f.pi.answer(request.key, { kind: "question", answers: [answer] });
    const second = ask(f, fields);
    expect(second.key).not.toBe(request.key);
    f.pi.answer(request.key, { kind: "question", answers: [answer] });
    f.pi.answer(second.key, { kind: "question", answers: null });
    expect(f.commands.slice(3)).toEqual([
      { type: "extension_ui_response", id: "q", ...response },
      cancellation,
    ]);
    expect(f.clock.pending).toBe(0);
  },
);

test("a Pi editor preserves tabs and line endings in the supplied file and the reply", () => {
  const f = running();
  const prefill = "all:\n\tgo build\r\n";
  const request = ask(f, { method: "editor", prefill });
  expect(request.details.questions).toMatchObject([
    { text: "Name\n" + prefill, piDialog: { titleLength: 4 } },
  ]);
  const value = prefill.replace("build", "test");
  f.pi.answer(request.key, { kind: "question", answers: [{ chosen: [], written: value }] });
  expect(f.commands.at(-1)).toEqual({ type: "extension_ui_response", id: "q", value });
});

test("a prefill too long for the whole question cancels the editor with a notice", () => {
  const f = running();
  f.send({ ...input, method: "editor", prefill: "x".repeat(3996) });
  expect(f.commands.slice(3)).toEqual([cancellation]);
  expect(f.events.at(-1)).toMatchObject({
    content: { kind: "notice", text: expect.stringMatching(/too long/i) },
  });
  expect(f.events.some((e) => e.type === "request")).toBe(false);
  expect(ask(f, { method: "editor", prefill: "🐋".repeat(3995) }).details.questions).toMatchObject([
    { text: "Name\n" + "🐋".repeat(3995) },
  ]);
});

test("cuts count code points and a selected label goes back intact", () => {
  const f = running();
  const full = "🐋".repeat(201);
  const label = "🐋".repeat(199) + "…";
  const options = Array.from({ length: 14 }, (_, i) => String(i)).concat("🐋".repeat(200), full);
  const id = "🐋".repeat(512);
  const request = ask(f, { id, method: "select", title: "🐋".repeat(5000), options });
  expect(request.details.questions).toMatchObject([
    {
      text: "🐋".repeat(3999) + "…",
      options: [...options.slice(0, -1), label].map((label) => ({ label })),
    },
  ]);
  expect(f.logs).toHaveLength(2);
  expect(f.logs.join("")).not.toContain("🐋");
  f.pi.answer(request.key, { kind: "question", answers: [{ chosen: [label], written: null }] });
  expect(f.commands.slice(3)).toEqual([{ type: "extension_ui_response", id, value: full }]);
});

test("sixteen dialogs can wait together and a slot is freed by dismissal", () => {
  const f = running();
  const requests = Array.from({ length: 16 }, (_, i) => ask(f, { id: String(i) }));
  expect(new Set(requests.map((r) => r.key)).size).toBe(16);
  f.send(input);
  expect(f.events.at(-1)).toMatchObject({ content: { kind: "notice" } });
  expect(f.commands.slice(3)).toEqual([cancellation]);
  f.pi.answer(requests[0]!.key, { kind: "question", answers: null });
  ask(f);
  expect(f.clock.pending).toBe(16);
  f.pi.interrupt();
  expect(f.commands.filter((c) => c.cancelled)).toHaveLength(18);
  expect(f.commands.at(-1)?.type).toBe("clear_queue");
});

test.each([1000, 86400000, 86400001])(
  "timeout %i withdraws once, cancelling only beyond a day",
  (timeout) => {
    const f = running();
    const { key } = ask(f, { timeout, method: "select", options: ["Yes"] });
    f.clock.advance(Math.min(timeout, 86400000) - 1);
    expect(f.events.at(-1)?.type).toBe("request");
    f.clock.advance(1);
    expect(f.events.at(-1)).toEqual({ type: "request-withdrawn", key });
    f.pi.answer(key, { kind: "question", answers: [{ chosen: ["Yes"], written: null }] });
    expect(f.commands.slice(3)).toEqual(timeout > 86400000 ? [cancellation] : []);
    expect(f.clock.pending).toBe(0);
  },
);

test.each([0, undefined])("timeout %s holds no timer", (timeout) => {
  const f = running();
  const { key } = ask(f, { timeout });
  expect(f.clock.pending).toBe(0);
  f.clock.advance(86400001);
  f.pi.answer(key, { kind: "question", answers: [written] });
  expect(f.commands.at(-1)).toEqual({ type: "extension_ui_response", id: "q", value: "blue" });
});

test.each(["stop", "settle", "close", "exit"])(
  "%s clears the timer and ignores late answers",
  (action) => {
    const f = running();
    const { key } = ask(f);
    if (action === "stop") {
      f.pi.interrupt();
      f.send({ ...input, id: "stopping" });
      expect(f.events.at(-1)).toMatchObject({ content: { kind: "notice" } });
      f.reply(4);
      expect(f.commands.slice(3)).toMatchObject([
        cancellation,
        { type: "clear_queue" },
        { ...cancellation, id: "stopping" },
        { type: "abort" },
      ]);
      f.settle(true);
    } else if (action === "settle") {
      f.send({ type: "turn_end" });
      f.settle();
      f.send({ ...input, id: "settling" });
      expect(f.events.at(-1)).toMatchObject({ content: { kind: "notice" } });
      f.reply(3, {});
      expect(f.events.at(-1)?.type).toBe("turn-ended");
      f.send({ ...input, id: "between" });
      expect(f.events.at(-1)?.type).toBe("turn-ended");
      expect(f.commands.slice(4)).toEqual([
        cancellation,
        { ...cancellation, id: "settling" },
        { ...cancellation, id: "between" },
      ]);
      expect(f.logs.filter((line) => line.includes("Cancelled"))).toHaveLength(2);
    } else if (action === "close") f.pi.close();
    else f.pi.exited({ code: 1, signal: null });
    expect(f.clock.pending).toBe(0);
    expect(f.commands.filter((c) => c.id === "q")).toEqual(action === "exit" ? [] : [cancellation]);
    if (action === "stop" || action === "settle") {
      f.pi.start("next");
      f.reply(f.commands.length - 1, { disposition: "started" });
      ask(f, { timeout: 0 });
    }
    const count = f.commands.length;
    f.clock.advance(1000);
    f.pi.answer(key, { kind: "question", answers: [written] });
    expect(f.commands).toHaveLength(count);
    expect(f.events.some((e) => e.type === "request-withdrawn")).toBe(false);
  },
);

test("a dialog sharing a command id neither consumes the reply nor takes a command number", () => {
  const f = fixture();
  f.pi.start("first");
  const { key } = ask(f, { id: "1", timeout: undefined });
  f.clock.advance(30001);
  expect(f.closed()).toBe(0);
  f.pi.answer(key, { kind: "question", answers: [written] });
  f.reply(0, initial);
  expect(f.commands.slice(1)).toMatchObject([
    { id: "1", type: "extension_ui_response", value: "blue" },
    { id: "3", type: "prompt" },
  ]);
  f.reply(2, { disposition: "started" });
  f.reply(3, initial);
  f.clock.advance(30001);
  expect(f.closed()).toBe(0);
});

test("the prompt deadline resumes only after the last question expires", () => {
  const f = fixture();
  f.pi.start("first");
  f.reply(0, initial);
  f.clock.advance(1000);
  const { key } = ask(f, { timeout: 0 });
  ask(f, { id: "second", timeout: 40000 });
  f.pi.answer(key, { kind: "question", answers: null });
  f.clock.advance(40000 + 28999);
  expect(f.closed()).toBe(0);
  f.clock.advance(1);
  expect(f.closed()).toBe(1);
});

test("control characters in a choice are hidden but its original value goes back to Pi", () => {
  const f = running();
  const { key, details } = ask(f, { method: "select", title: "A\0B", options: ["one\ttwo"] });
  expect(details.questions).toMatchObject([{ text: "A B", options: [{ label: "one two" }] }]);
  f.pi.answer(key, { kind: "approval", choice: "one two" });
  f.pi.answer(key, { kind: "question", answers: [] });
  f.pi.answer(key, { kind: "question", answers: [{ chosen: ["other"], written: null }] });
  expect(f.commands).toHaveLength(3);
  f.pi.answer(key, { kind: "question", answers: [{ chosen: ["one two"], written: null }] });
  expect(f.commands.slice(3)).toEqual([
    { type: "extension_ui_response", id: "q", value: "one\ttwo" },
  ]);
});

function block(f: Run) {
  const value = "x".repeat(f.input.writableHighWaterMark);
  const { key } = ask(f, { method: "select", id: "block", options: [value], timeout: 0 });
  f.input.cork();
  f.pi.answer(key, {
    kind: "question",
    answers: [{ chosen: ["x".repeat(199) + "…"], written: null }],
  });
  expect(f.input.writableNeedDrain).toBe(true);
}

async function drain(f: Run) {
  const drained = once(f.input, "drain");
  f.input.uncork();
  await drained;
}

test("a blocked steer becomes pending only when written", async () => {
  const f = running();
  block(f);
  f.pi.steer("key", "correction", []);
  const pending = () => f.events.filter((event) => event.type === "message-pending");
  expect(pending()).toEqual([]);
  await drain(f);
  expect(pending()).toEqual([{ type: "message-pending", key: "key", pending: true }]);
});

test("a queued answer reserves its Pi id until the write", async () => {
  const f = running();
  block(f);
  const { key } = ask(f);
  f.pi.answer(key, { kind: "question", answers: [written] });
  f.send(input);
  const next = f.events.at(-1);
  if (next?.type === "request")
    f.pi.answer(next.key, { kind: "question", answers: [{ chosen: [], written: "second" }] });
  await drain(f);
  expect(f.events.at(-1)).toMatchObject({ type: "turn-ended", outcome: "failed" });
  expect(f.commands.filter((c) => c.id === "q")).toEqual([
    { type: "extension_ui_response", id: "q", value: "blue" },
  ]);
});

test("a queued cancellation reserves its Pi id until the write", async () => {
  const f = running();
  block(f);
  f.send({ ...input, title: "" });
  f.send(input);
  await drain(f);
  expect(f.events.at(-1)).toMatchObject({ type: "turn-ended", outcome: "failed" });
  expect(f.commands.filter((c) => c.id === "q")).toEqual([cancellation]);
});

test("exit discards replies still waiting to drain during shutdown", async () => {
  const f = running();
  block(f);
  ask(f);
  f.pi.close();
  f.pi.exited({ code: 0, signal: null });
  await drain(f);
  expect(f.commands.slice(4)).toEqual([]);
  expect(f.clock.pending).toBe(0);
});

test("closing a blocked conversation delivers each cancellation before EOF", async () => {
  const f = running();
  block(f);
  for (const id of ["a", "b", "c", "d"]) ask(f, { id });
  const finished = once(f.input, "finish");
  f.pi.close();
  await drain(f);
  expect(f.commands.slice(4)).toEqual(["a", "b", "c", "d"].map((id) => ({ ...cancellation, id })));
  await finished;
  expect(f.clock.pending).toBe(0);
});

test.each(["malformed", "stopping", "cap", "answer", "dismiss"])(
  "a blocked %s response expires at Pi's deadline",
  async (action) => {
    const f = running();
    if (action === "cap") {
      ask(f, { timeout: 86400001 });
      f.clock.advance(86400000 - 10);
    }
    block(f);
    if (action === "stopping") f.pi.interrupt();
    if (action === "malformed" || action === "stopping")
      f.send({ ...input, title: action === "malformed" ? "" : "Name" });
    if (action === "answer" || action === "dismiss") {
      const { key } = ask(f);
      f.pi.answer(key, { kind: "question", answers: action === "dismiss" ? null : [written] });
    }
    f.clock.advance(action === "cap" ? 11 : 1000);
    await drain(f);
    expect(f.commands.filter((c) => c.id === "q")).toEqual([]);
    if (action !== "stopping") ask(f);
  },
);
