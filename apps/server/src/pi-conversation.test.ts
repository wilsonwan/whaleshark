import { PassThrough } from "node:stream";
import { expect, test } from "vite-plus/test";
import type { AdapterEvent } from "./adapter.ts";
import { PiConversation } from "./pi-conversation.ts";
import { TestClock } from "./test-sessions.ts";
import type { Fields } from "./pi-rpc.ts";

function fixture(reference?: string) {
  const events: AdapterEvent[] = [];
  const commands: Fields[] = [];
  const drops: string[] = [];
  const logs: string[] = [];
  const raw: string[] = [];
  const input = new PassThrough();
  input.on("data", (data: Buffer) => commands.push(JSON.parse(data.toString()) as Fields));
  const clock = new TestClock();
  let closes = 0;
  const pi = new PiConversation(
    {
      reference,
      report: (event) => events.push(event),
      log: (line) => logs.push(line),
      rawLog: (line) => raw.push(line),
      drop: (reason) => drops.push(reason),
    },
    input,
    clock,
    () => {
      closes++;
      pi.close();
    },
  );
  const send = (record: Fields) => pi.line(JSON.stringify(record));
  const reply = (index: number, data: Fields = {}, extra: Fields = {}) => {
    const command = commands[index]!;
    send({
      type: "response",
      id: command.id,
      command: command.type,
      success: true,
      data,
      ...extra,
    });
  };
  const running = (id = "ref") => {
    pi.start("text");
    reply(0);
    reply(1, { disposition: "started" });
    reply(2, { sessionId: id });
  };
  const settle = (aborted = false) => send({ type: "agent_settled", aborted });
  return {
    pi,
    events,
    logs,
    raw,
    drops,
    commands,
    send,
    reply,
    running,
    settle,
    clock,
    closed: () => closes,
  };
}

const delta = {
  type: "message_update",
  assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "a" },
};

test("the first successful prompt asks once for the reference, even after refusal", () => {
  const { pi, commands, events, reply } = fixture();
  pi.start("one");
  reply(0);
  expect(commands[1]).toMatchObject({ type: "prompt", message: "one" });
  reply(1, {}, { success: false, error: "!".repeat(3000) });
  expect(events[0]).toMatchObject({ outcome: "failed", error: "!".repeat(1999) + "…" });
  expect(commands).toHaveLength(2);
  pi.start("two");
  reply(2, { disposition: "handled" });
  expect(commands[3]).toMatchObject({ type: "get_state" });
  expect(events.at(-1)).toEqual({ type: "turn-ended", outcome: "done" });
  reply(3, { sessionId: "🐋".repeat(1024) });
  pi.start("three");
  reply(4, { disposition: "queued" });
  expect(events.slice(2)).toEqual([
    { type: "reference", reference: "🐋".repeat(1024) },
    { type: "turn-ended", outcome: "failed", error: "Pi did not start the turn." },
  ]);
  expect(commands).toHaveLength(5);
});

test("invalid references never reach the server", () => {
  for (const id of ["", "🐋".repeat(1025)]) {
    const { running, logs, events } = fixture();
    running(id);
    expect(events).toEqual([]);
    expect(logs).toHaveLength(1);
  }
});

test("a moved session fails before any prompt and a startup error keeps the reference", () => {
  const moved = fixture("ref");
  moved.pi.start("private prompt");
  moved.pi.line("Session found in different project: /other");
  expect(moved.commands.map((c) => c.type)).toEqual(["get_state"]);
  expect(moved.events).toEqual([
    {
      type: "turn-ended",
      outcome: "failed",
      error: "Pi keeps this conversation in another folder, so Whaleshark cannot continue it here.",
    },
  ]);
  expect(moved.closed()).toBe(1);
  const failed = fixture("ref");
  failed.pi.start("text");
  failed.pi.stderr("cannot start\n" + "a".repeat(4000));
  failed.pi.exited({ code: 1, signal: null });
  expect(failed.events).toMatchObject([
    { outcome: "failed", error: "cannot start " + "a".repeat(1986) + "…" },
    { type: "exited", code: 1 },
  ]);
});

test("a malformed response or event never consumes a valid reply or the next turn", () => {
  const { pi, events, send, reply, drops, settle, logs, raw } = fixture();
  send(delta);
  pi.start("text");
  settle();
  reply(0);
  reply(1, { disposition: {} });
  send(delta);
  reply(1, { disposition: "started" });
  reply(2, { sessionId: "s" });
  send({ type: "agent_settled", aborted: "no" });
  send({ type: "tool_execution_end", toolCallId: "other" });
  pi.line("{");
  send({ type: "response", command: "parse", success: false });
  send({ type: "agent_end" });
  expect(events).toEqual([{ type: "reference", reference: "s" }]);
  send(delta);
  settle();
  settle();
  send(delta);
  pi.start("next");
  reply(1, { disposition: "handled" });
  settle();
  reply(3, { disposition: "started" });
  send(delta);
  settle();
  expect(events.map((e) => e.type)).toEqual([
    "reference",
    "item-added",
    "turn-ended",
    "item-added",
    "turn-ended",
  ]);
  expect(events[1]).not.toEqual(events[3]);
  expect(drops).toHaveLength(11);
  expect(raw).toContain("{");
  expect(logs).toEqual(["Dropped 2 Pi records after turn 1 ended"]);
});

test("stop before the prompt, during acceptance and during settlement ends only once", () => {
  const early = fixture();
  early.pi.start("never");
  early.pi.interrupt();
  early.reply(0);
  expect(early.commands.map((c) => c.type)).toEqual(["get_state"]);
  expect(early.events).toEqual([{ type: "turn-ended", outcome: "interrupted" }]);
  const { pi, commands, events, reply, settle } = fixture();
  pi.start("pending");
  reply(0);
  pi.interrupt();
  expect(commands.map((c) => c.type)).toEqual(["get_state", "prompt"]);
  reply(1, { disposition: "started" });
  pi.interrupt();
  expect(commands.map((c) => c.type)).toEqual(["get_state", "prompt", "get_state", "clear_queue"]);
  settle(true);
  reply(3);
  pi.interrupt();
  settle(true);
  expect(commands).toHaveLength(4);
  expect(events).toEqual([{ type: "turn-ended", outcome: "interrupted" }]);
});

test.each(["tool", "confirm", "input", "select", "editor"])(
  "stop at %s clears the queue before abort and waits for settlement",
  (phase) => {
    const { pi, commands, events, send, reply, running, settle } = fixture();
    running();
    if (phase === "tool")
      send({
        type: "tool_execution_start",
        toolName: "bash",
        toolCallId: "t",
        args: { command: "pwd" },
      });
    else {
      send({ type: "extension_ui_request", method: phase, id: "ui" });
      expect(commands.at(-1)).toEqual({ type: "extension_ui_response", id: "ui", cancelled: true });
      expect(events.at(-1)).toMatchObject({ content: { kind: "notice" } });
    }
    pi.interrupt();
    expect(commands.at(-1)?.type).toBe("clear_queue");
    reply(commands.length - 1);
    expect(commands.at(-1)?.type).toBe("abort");
    reply(commands.length - 1);
    expect(events.some((e) => e.type === "turn-ended")).toBe(false);
    settle(true);
    settle(true);
    expect(events.filter((e) => e.type === "turn-ended")).toEqual([
      { type: "turn-ended", outcome: "interrupted" },
    ]);
  },
);

test("a timed-out control command fails the turn and closes the session", () => {
  const { pi, clock, events, closed } = fixture();
  pi.start("prompt");
  clock.advance(30000);
  expect(closed()).toBe(1);
  expect(events).toEqual([
    {
      type: "turn-ended",
      outcome: "failed",
      error: "Pi stopped answering. Send the message again.",
    },
  ]);
});

test("only the last assistant error or final retry failure survives, and abort wins", () => {
  const { running, send, events, settle, pi, reply } = fixture();
  running();
  const assistant = (stopReason: string) =>
    send({
      type: "message_end",
      message: { role: "assistant", stopReason, errorMessage: "error", content: [] },
    });
  assistant("error");
  send({ type: "agent_end", willRetry: true });
  assistant("stop");
  settle();
  expect(events.at(-1)).toMatchObject({ outcome: "done" });
  pi.start("next");
  reply(3, { disposition: "started" });
  assistant("error");
  send({ type: "auto_retry_end", success: false, finalError: "last" });
  settle(true);
  expect(events.at(-1)).toMatchObject({ outcome: "interrupted" });
});

test("a malformed response cannot clear a stop or abort the next turn", () => {
  const { running, send, reply, settle, commands, pi, events } = fixture();
  running();
  pi.interrupt();
  send({ type: "response", id: "4", command: "clear_queue", success: 1 });
  settle(true);
  pi.start("next");
  reply(4, { disposition: "started" });
  reply(3);
  expect(commands.map((c) => c.type)).not.toContain("abort");
  settle();
  expect(events.slice(1)).toEqual([
    { type: "turn-ended", outcome: "interrupted" },
    { type: "turn-ended", outcome: "done" },
  ]);
});

test("extension request identifiers are bounded, and queue refusal closes a stopped run", () => {
  const { running, send, reply, commands, pi, events, closed } = fixture();
  running();
  send({ type: "extension_ui_request", method: "input", id: "q".repeat(1025) });
  expect(commands).toHaveLength(3);
  send({ type: "extension_ui_request", method: "input", id: "q".repeat(1024) });
  expect(commands[3]?.cancelled).toBe(true);
  pi.interrupt();
  reply(4, {}, { success: false, error: "blocked" });
  expect(events.at(-1)).toMatchObject({ outcome: "failed", error: "blocked" });
  expect(closed()).toBe(1);
});
