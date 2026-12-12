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

test("a late level refusal cannot undo a second switch after the server timeout", async () => {
  const f = running();
  const first = f.pi.setModel("other/reason", "high");
  f.reply(3, reason);
  await Promise.resolve();
  f.clock.advance(10000);
  const second = f.pi.setModel("example/plain", "off");
  await confirm(f, 5, { ...selected, model: plain, thinkingLevel: "off" });
  expect(await second).toEqual({ outcome: "switched" });
  f.reply(4, {}, { success: false, error: "unavailable" });
  await Promise.resolve();
  await Promise.resolve();
  expect(f.commands).toHaveLength(8);
  expect(await first).toMatchObject({ outcome: "refused" });
  f.settle();
  f.pi.start("again");
  f.reply(8, { disposition: "started" });
  f.send({
    type: "message_update",
    assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "ok" },
  });
  expect(f.events.at(-1)).toMatchObject({ content: { model: "Plain" } });
});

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

test.each([2000, 2001])("prompt errors of length %i are bounded at 2000", (size) => {
  const f = fixture();
  f.pi.start("text");
  f.reply(0);
  f.reply(1, {}, { success: false, error: "a".repeat(size) });
  expect(f.events[0]).toMatchObject({
    error: size === 2000 ? "a".repeat(2000) : "a".repeat(1999) + "…",
  });
});

test.each([1024, 1025])("switch refusals of length %i are bounded at 1024", async (size) => {
  const f = running();
  const change = f.pi.setModel("example/plain", "off");
  f.reply(3, {}, { success: false, error: "a".repeat(size) });
  expect(await change).toEqual({
    outcome: "refused",
    text: size === 1024 ? "a".repeat(1024) : "a".repeat(1023) + "…",
  });
});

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
    expect(f.events.slice(1)).toEqual([{ type: "turn-ended", outcome: "interrupted" }]);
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

test.each([true, false])(
  "the manual reply supplies missing compaction details (success %s)",
  (success) => {
    const f = fixture();
    f.pi.compact();
    f.reply(0);
    f.send({ type: "compaction_end", reason: "manual", result: success ? {} : undefined });
    f.reply(2, { contextUsage: null });
    if (success) f.reply(1, { tokensBefore: 40, estimatedTokensAfter: 12 });
    else f.reply(1, {}, { success: false, error: "no room" });
    expect(f.events).toMatchObject([
      { type: "item-added", key: "1/compact/1" },
      {
        type: "item-changed",
        key: "1/compact/1",
        content: success
          ? { status: "done", tokensBefore: 40, tokensAfter: 12 }
          : { status: "failed", error: "no room" },
      },
      success ? { outcome: "done" } : { outcome: "failed", error: "no room" },
    ]);
  },
);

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
  expect(f.events.slice(1)).toEqual([]);
  user("expanded");
  expect(f.events.slice(1)).toEqual([{ type: "message-taken", key: "key" }]);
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
  expect(f.events[4]).toMatchObject({ content: { status: "failed", error: "no room" } });
  f.pi.compact();
  f.send({ type: "compaction_end", reason: "manual", aborted: true });
  f.reply(5, {}, { success: false, error: "aborted" });
  f.reply(6, {});
  expect(f.events.slice(7)).toMatchObject([
    { content: { status: "cancelled" } },
    { outcome: "interrupted" },
  ]);
});
