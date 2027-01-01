import { expect, test, vi } from "vite-plus/test";
import { fixture } from "./pi-fixture.ts";
const delta = {
  type: "message_update",
  assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "a" },
};

test("Pi confirms a start only when the prompt has been accepted", () => {
  const { pi, reply, events } = fixture();
  const refused = vi.fn();
  pi.start("One");
  pi.whenTurnStarts(refused);
  reply(0);
  expect(refused).not.toHaveBeenCalled();
  reply(1, {}, { success: false, error: "Cannot start" });
  expect(events.at(-1)).toMatchObject({ outcome: "failed", error: "Cannot start" });
  const started = vi.fn();
  pi.start("Two");
  pi.whenTurnStarts(started);
  expect(started).not.toHaveBeenCalled();
  reply(2, { disposition: "started" });
  expect(started).toHaveBeenCalledTimes(1);
  expect(refused).not.toHaveBeenCalled();
});

test("the first successful prompt asks once for the reference, even after refusal", () => {
  const { pi, commands, events, reply } = fixture();
  pi.start("one");
  reply(0, { sessionId: "🐋".repeat(1024) });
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
  expect(events.slice(1)).toEqual([
    { type: "reference", reference: "🐋".repeat(1024) },
    { type: "turn-ended", outcome: "done" },
    { type: "turn-ended", outcome: "failed", error: "Pi did not start the turn." },
  ]);
  expect(commands).toHaveLength(5);
});

test("invalid references never reach the server", () => {
  for (const id of ["", "🐋".repeat(1025), "--help", "id\0x"]) {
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
  expect(drops).toHaveLength(10);
  expect(raw).toContain("{");
  expect(logs).toEqual(["Dropped 2 Pi records after turn 1 ended"]);
});

test("normal Pi agent records stay out of drops and logs, while unknown records are still logged", () => {
  const { running, send, drops, raw } = fixture();
  running();
  for (const type of ["agent_start", "turn_start", "agent_end"]) send({ type });
  expect(drops).toEqual([]);
  expect(raw.some((line) => "piDropped" in (JSON.parse(line) as object))).toBe(false);
  send({ type: "unknown" });
  expect(drops).toEqual(['a Pi record "unknown"']);
  expect(raw.map((line) => JSON.parse(line))).toContainEqual({ piDropped: "unknown" });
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
  expect(events).toEqual([
    { type: "reference", reference: "ref" },
    { type: "turn-ended", outcome: "interrupted" },
  ]);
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

test("an unfamiliar block cannot hide an assistant authentication error", () => {
  const { running, send, events, settle, pi, reply } = fixture();
  running();
  settle();
  pi.start("next");
  reply(3, { disposition: "started" });
  send({ type: "agent_start" });
  send({
    type: "message_end",
    message: {
      role: "assistant",
      stopReason: "error",
      errorMessage: "401 Unauthorized",
      content: [{ type: "future" }],
    },
  });
  settle();
  expect(events.filter((event) => event.type === "turn-ended")).toEqual([
    { type: "turn-ended", outcome: "done" },
    { type: "turn-ended", outcome: "failed", error: "401 Unauthorized" },
  ]);
});

test.each([null, { code: 401 }])(
  "an assistant error with diagnostic %j still fails",
  (errorMessage) => {
    const { running, send, events, settle } = fixture();
    running();
    send({
      type: "message_end",
      message: { role: "assistant", stopReason: "error", errorMessage, content: [] },
    });
    settle();
    expect(events.at(-1)).toEqual({
      type: "turn-ended",
      outcome: "failed",
      error: "Pi could not finish the turn.",
    });
  },
);

test("a successful retry with an unfamiliar block clears the earlier error", () => {
  const { running, send, events, settle } = fixture();
  running();
  send({
    type: "message_end",
    message: { role: "assistant", stopReason: "error", errorMessage: "busy", content: [] },
  });
  send({ type: "agent_end", willRetry: true });
  send(delta);
  send({
    type: "message_end",
    message: { role: "assistant", stopReason: "stop", content: [{ type: "future" }] },
  });
  send({ type: "auto_retry_end", success: true });
  settle();
  expect(events.at(-1)).toEqual({ type: "turn-ended", outcome: "done" });
});

test("Pi fails a turn that settles at the output limit", () => {
  const { running, send, events, settle } = fixture();
  running();
  send({
    type: "message_end",
    message: { role: "assistant", stopReason: "length", content: [] },
  });
  settle();
  expect(events.at(-1)).toEqual({
    type: "turn-ended",
    outcome: "failed",
    error: "Pi reached the model's output limit.",
  });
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
  assistant("length");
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
  send({ type: "response", id: commands[3]?.id, command: "clear_queue", success: 1 });
  settle(true);
  pi.start("next");
  reply(4, { disposition: "started" });
  reply(3);
  send({ type: "agent_start" });
  expect(commands.map((c) => c.type)).not.toContain("abort");
  settle();
  expect(events.slice(1)).toEqual([
    { type: "turn-ended", outcome: "interrupted" },
    expect.objectContaining({ type: "usage", totalsOnly: true }),
    expect.objectContaining({ type: "usage", totalsOnly: true }),
    { type: "turn-ended", outcome: "done" },
  ]);
});

test("extension request identifiers are bounded, and queue refusal closes a stopped run", () => {
  const { running, send, reply, commands, pi, events, closed } = fixture();
  running();
  expect(commands).toHaveLength(3);
  send({ type: "extension_ui_request", method: "input", id: "q".repeat(1024) });
  expect(commands[3]?.cancelled).toBe(true);
  pi.interrupt();
  reply(4, {}, { success: false, error: "blocked" });
  expect(events.at(-1)).toMatchObject({ outcome: "failed", error: "blocked" });
  expect(closed()).toBe(1);
});

test("a malformed refusal leaves the genuine acceptance pending", () => {
  const { pi, reply, events, drops, settle } = fixture();
  pi.start("text");
  reply(0, { sessionId: "ref" });
  reply(1, {}, { success: false, error: {} });
  expect(events).toEqual([]);
  reply(1, { disposition: "started" });
  reply(2, { sessionId: "ref" });
  settle();
  expect(events.at(-1)).toMatchObject({ outcome: "done" });
  expect(drops).toHaveLength(1);
});

test("only a clear_queue reply with both text queues permits abort", () => {
  const { pi, running, reply, commands, drops } = fixture();
  running();
  pi.interrupt();
  for (const data of [1, {}, { steering: [1], followUp: [] }, { steering: [], followUp: null }])
    reply(3, {}, { data });
  expect(commands).toHaveLength(4);
  expect(drops).toHaveLength(4);
  reply(3, { steering: ["queued"], followUp: [] });
  expect(commands[4]?.type).toBe("abort");
});

test.each(["other id", "fork on stderr"])("resume refuses %s before sending text", (reason) => {
  const { pi, commands, reply, events, closed } = fixture("ref");
  pi.start("private");
  if (reason === "fork on stderr") pi.stderr("Session found in different project: /elsewhere");
  reply(0, { sessionId: reason === "other id" ? "other" : "ref" });
  expect(commands.map((c) => c.type)).toEqual(["get_state"]);
  expect(events).toMatchObject([{ outcome: "failed" }]);
  expect(closed()).toBe(1);
});

test.each(["clear_queue", "get_state"])("an unanswered %s expires with its turn", (command) => {
  const { pi, commands, reply, events, settle, clock, send, closed } = fixture();
  pi.start("first");
  reply(0, { sessionId: "ref" });
  reply(1, { disposition: "started" });
  if (command === "clear_queue") {
    reply(2, { sessionId: "ref" });
    pi.interrupt();
  }
  settle(command === "clear_queue");
  expect(events.at(-1)).toMatchObject({ type: "turn-ended" });
  pi.start("next");
  reply(commands.length - 1, { disposition: "started" });
  send(delta);
  clock.advance(31000);
  expect(closed()).toBe(0);
  settle();
  expect(events.at(-1)).toMatchObject({ outcome: "done" });
});

test("settled stops free all slots even when abort replies never arrive", () => {
  const { pi, commands, running, reply, events, settle, closed } = fixture();
  running();
  for (let i = 0; i < 17; i++) {
    pi.interrupt();
    reply(commands.length - 1, { steering: [], followUp: [] });
    expect(commands.at(-1)?.type).toBe("abort");
    settle(true);
    pi.start("again");
    expect(closed()).toBe(0);
    reply(commands.length - 1, { disposition: "started" });
  }
  expect(events.filter((e) => e.type === "turn-ended")).toHaveLength(17);
});

test("a blocking dialog that cannot be cancelled closes the turn once", () => {
  const { running, events, send, closed, clock } = fixture();
  running();
  send({ type: "extension_ui_request", method: "input", id: "q".repeat(1025) });
  clock.advance(86400000);
  expect(closed()).toBe(1);
  expect(events.slice(1)).toMatchObject([{ type: "turn-ended", outcome: "failed" }]);
});

test("an early settlement is applied once after prompt acceptance", () => {
  const { pi, events, reply, settle } = fixture();
  pi.start("first");
  reply(0, { sessionId: "ref" });
  settle();
  expect(events).toEqual([]);
  reply(1, { disposition: "started" });
  settle(true);
  expect(events).toEqual([
    { type: "reference", reference: "ref" },
    { type: "turn-ended", outcome: "done" },
  ]);
});

test("a prompt without acceptance closes after 30 seconds even with early settlement", () => {
  const { pi, events, reply, settle, clock, closed } = fixture();
  pi.start("first");
  reply(0, { sessionId: "ref" });
  settle();
  clock.advance(29999);
  expect(events).toEqual([]);
  clock.advance(1);
  expect(closed()).toBe(1);
  expect(events).toMatchObject([{ outcome: "failed" }]);
});

test("a stale settlement after the next acceptance cannot finish that run", () => {
  const { pi, events, running, reply, settle, send, clock } = fixture();
  running();
  settle();
  pi.start("next");
  reply(3, { disposition: "started" });
  settle(true);
  expect(events).toHaveLength(2);
  send(delta);
  clock.advance(31000);
  settle();
  expect(events.slice(2)).toMatchObject([{ type: "item-added" }, { outcome: "done" }]);
  expect(clock.pending).toBe(0);
});

test("exit after acceptance keeps the startup reference even without a second state", () => {
  const { pi, events, reply } = fixture();
  pi.start("first");
  reply(0, { sessionId: "ref" });
  reply(1, { disposition: "started" });
  pi.exited({ code: 1, signal: null });
  expect(events).toEqual([
    { type: "reference", reference: "ref" },
    { type: "exited", code: 1, signal: null },
  ]);
});

test.each([true, false])(
  "an ambiguous settlement checks whether Pi is still streaming (%s)",
  (isStreaming) => {
    const { pi, commands, events, running, reply, settle, drops } = fixture();
    running();
    settle();
    pi.start("again");
    reply(3, { disposition: "started" });
    settle();
    settle();
    expect(commands.slice(4)).toMatchObject([{ type: "get_state" }]);
    reply(4, { sessionId: "ref", isStreaming });
    if (isStreaming) {
      expect(events).toHaveLength(2);
      expect(drops).toContain("a Pi settlement before the current run");
      settle();
    }
    expect(events.slice(2)).toEqual([{ type: "turn-ended", outcome: "done" }]);
  },
);

test("no usable state at settlement fails clearly instead of losing the conversation", () => {
  const { pi, reply, events, closed, settle } = fixture();
  pi.start("text");
  reply(0, { sessionId: "--invalid" });
  reply(1, { disposition: "started" });
  settle();
  expect(events).toMatchObject([
    { outcome: "failed", error: expect.stringContaining("session id") },
  ]);
  expect(closed()).toBe(1);
});

const firstModel = { provider: "example", id: "one", name: "First", input: ["image"] };
const secondModel = { provider: "other", id: "two/b", name: "Second" };
const initialState = { sessionId: "ref", model: firstModel, thinkingLevel: "medium" };
const nextState = { sessionId: "ref", model: secondModel, thinkingLevel: "high" };

test("a switch can finish after settlement without changing an earlier assistant message", async () => {
  const { pi, commands, reply, send, events, settle } = fixture();
  pi.start("one");
  reply(0, initialState);
  reply(1, { disposition: "started" });
  reply(2, initialState);
  send(delta);
  const switched = pi.setModel("other/two/b", "high");
  expect(commands[3]).toMatchObject({ type: "set_model", provider: "other", modelId: "two/b" });
  reply(3, secondModel);
  await Promise.resolve();
  send({
    type: "message_end",
    message: { role: "assistant", stopReason: "stop", content: [{ type: "text", text: "full" }] },
  });
  settle();
  expect(events.slice(1)).toMatchObject([
    { content: { model: "First" } },
    { content: { model: "First", text: "full" } },
    { outcome: "done" },
  ]);
  expect(commands[4]).toMatchObject({ type: "set_thinking_level", level: "high" });
  reply(4);
  await Promise.resolve();
  reply(5, nextState);
  expect(await switched).toEqual({ outcome: "switched" });
  pi.start("two");
  reply(6, { disposition: "started" });
  send(delta);
  expect(events.at(-1)).toMatchObject({ content: { model: "Second" } });
  const pending = pi.setModel("example/one", "off");
  pi.close();
  expect(await pending).toMatchObject({ outcome: "failed" });
});

test.each([true, false])(
  "a refused level restores the last effective pair or closes Pi (restore %s)",
  async (restore) => {
    const { pi, commands, reply, send, events, closed } = fixture();
    pi.start("first");
    reply(0, initialState);
    reply(1, { disposition: "started" });
    reply(2, initialState);
    send({ type: "thinking_level_changed", level: "low" });
    const result = pi.setModel("other/two/b", "high");
    send({ type: "thinking_level_changed", level: "off" });
    reply(3, secondModel);
    await Promise.resolve();
    reply(4, {}, { success: false, error: "x".repeat(2001) });
    await Promise.resolve();
    await Promise.resolve();
    expect(commands[5]).toMatchObject({ type: "set_model", provider: "example", modelId: "one" });
    if (restore) {
      reply(5, firstModel);
      await Promise.resolve();
      expect(commands[6]).toMatchObject({ type: "set_thinking_level", level: "low" });
      reply(6);
      await Promise.resolve();
      reply(7, { ...initialState, thinkingLevel: "low" });
    } else reply(5, {}, { success: false, error: "gone" });
    expect(await result).toEqual({ outcome: "refused", text: "x".repeat(1023) + "…" });
    expect(closed()).toBe(restore ? 0 : 1);
    if (!restore)
      expect(events.at(-1)).toMatchObject({
        outcome: "failed",
        error: expect.stringContaining("restore"),
      });
  },
);

test("early steers wait for acceptance and only taken messages release the next steer", () => {
  const { pi, commands, reply, send, events, settle } = fixture();
  pi.start("same");
  pi.steer("a", "same", []);
  pi.steer("b", "also", []);
  pi.steer("c", "last", []);
  reply(0);
  expect(commands).toHaveLength(2);
  reply(1, { disposition: "started" });
  reply(2);
  const user = (content: string) =>
    send({ type: "message_start", message: { role: "user", content } });
  expect(commands[3]).toMatchObject({ type: "steer", message: "same" });
  user("same");
  send({ type: "queue_update", steering: ["expanded"] });
  user("expanded");
  send({ type: "queue_update", steering: [] });
  user("unrelated");
  user("expanded");
  expect(events).toEqual([
    { type: "message-pending", key: "a", pending: true },
    { type: "reference", reference: "ref" },
  ]);
  reply(3, { disposition: "queued" });
  user("expanded");
  expect(commands[4]).toMatchObject({ type: "steer", message: "also" });
  reply(4, {}, { success: false, error: "refused" });
  expect(commands[5]).toMatchObject({ type: "steer", message: "last" });
  settle();
  expect(events.slice(2)).toEqual([
    { type: "message-taken", key: "a" },
    { type: "message-pending", key: "b", pending: true },
    { type: "message-pending", key: "b", pending: false },
    { type: "message-pending", key: "c", pending: true },
  ]);
  reply(5, { disposition: "handled" });
  expect(events.slice(6)).toEqual([
    { type: "message-taken", key: "c" },
    { type: "turn-ended", outcome: "done" },
  ]);
});

test("a queued steer without a matching user message cannot escape into the next run", () => {
  const { running, send, pi, reply, events, settle, closed } = fixture();
  running();
  pi.steer("key", "word", []);
  reply(3, { disposition: "queued" });
  send({ type: "queue_update", steering: [] });
  settle();
  expect(events.slice(1)).toMatchObject([
    { type: "message-pending", key: "key", pending: true },
    { type: "turn-ended", outcome: "failed" },
  ]);
  expect(closed()).toBe(1);
});

test("at most twenty steers wait, and stopping before a receipt closes the process", () => {
  const { running, pi, commands, reply, settle, closed } = fixture();
  running();
  for (let i = 0; i < 21; i++) pi.steer(String(i), String(i), []);
  for (let i = 0; i < 20; i++) reply(3 + i, { disposition: "handled" });
  expect(commands.filter((c) => c.type === "steer")).toHaveLength(20);
  pi.steer("last", "last", []);
  pi.interrupt();
  settle(true);
  expect(closed()).toBe(1);
});

test.each([true, false])(
  "paths and ordinary steers pass while command discovery is unavailable (pending: %s)",
  (pending) => {
    const { pi, reply, commands, events } = fixture(undefined, true);
    pi.start("first");
    reply(0);
    reply(2, { disposition: "started" });
    reply(3);
    const path = "/project/src/main.ts is the right file";
    if (!pending) pi.steer("cmd", "/review", []);
    pi.steer("path", path, []);
    pi.steer("stop", "Stop editing that file", []);
    if (!pending) reply(1, {}, { success: false, error: "Unavailable" });
    expect(commands[4]).toMatchObject({ type: "steer", message: path });
    reply(4, { disposition: "handled" });
    expect(commands[5]).toMatchObject({ type: "steer", message: "Stop editing that file" });
    reply(5, { disposition: "handled" });
    expect(events.filter((e) => e.type === "message-taken")).toEqual([
      { type: "message-taken", key: "path" },
      { type: "message-taken", key: "stop" },
    ]);
  },
);

test("a failed refresh leaves unresolved commands untaken without holding ordinary steers", () => {
  const { pi, reply, commands, settle } = fixture(undefined, true);
  pi.start("first");
  reply(0);
  reply(1, { commands: [] });
  reply(2, { disposition: "started" });
  reply(3);
  settle();
  reply(4, {}, { success: false, error: "Unavailable" });
  pi.start("again");
  reply(5, { disposition: "started" });
  pi.steer("cmd", "/review", []);
  pi.steer("stop", "Stop", []);
  expect(commands.at(-1)).toMatchObject({ type: "steer", message: "Stop" });
});

test("commands survive settlement, ignore invalid or unchanged lists, and leave extension steers untaken", () => {
  const { pi, reply, events, settle, commands, send } = fixture(undefined, true);
  pi.start("first");
  reply(0);
  const names = ["start", "git:commit/all"];
  const list = { commands: names.map((name) => ({ name, source: "extension" })) };
  reply(1, list);
  reply(2, { disposition: "started" });
  reply(3);
  for (const name of names) pi.steer(name, "/" + name + " args", []);
  expect(commands).toHaveLength(4);
  settle();
  expect(commands[4]?.type).toBe("get_commands");
  reply(4, list);
  for (const data of [{ commands: null }, { commands: [] }]) {
    pi.start("again");
    reply(commands.length - 1, { disposition: "started" });
    send(delta);
    settle();
    reply(commands.length - 1, data);
  }
  expect(events.filter((e) => e.type === "commands")).toEqual([
    { type: "commands", commands: names.map((name) => ({ name, description: null, hint: null })) },
    { type: "commands", commands: [] },
  ]);
});

test("only the latest valid context is reported, before the final settlement", () => {
  const { running, send, reply, events, settle } = fixture();
  running();
  for (const [i, tokens] of [null, -1, 0, 2.5, Number.MAX_SAFE_INTEGER + 1].entries()) {
    send({ type: "turn_end" });
    reply(3 + i, { contextUsage: { tokens, contextWindow: tokens === 0 ? 0 : 1 } });
  }
  send({ type: "turn_end" });
  send({ type: "turn_end" });
  settle();
  reply(8, { contextUsage: { tokens: 1, contextWindow: 2 } });
  expect(events).toHaveLength(1);
  reply(9, { contextUsage: { tokens: 3, contextWindow: 2 } });
  expect(events.slice(1)).toEqual([
    { type: "context", used: 3, limit: 2 },
    expect.objectContaining({ type: "usage", totalsOnly: true }),
    { type: "turn-ended", outcome: "done" },
  ]);
});

test("manual compaction joins events to a single reply and hides both summaries", () => {
  const { pi, send, reply, events, raw, settle } = fixture();
  pi.compact();
  reply(0);
  send({ type: "compaction_start", reason: "manual" });
  const result = { summary: "secret", tokensBefore: -1, estimatedTokensAfter: 0 };
  send({ type: "compaction_end", reason: "manual", result });
  settle();
  reply(1, result);
  expect(events).toHaveLength(3);
  reply(2, { contextUsage: null });
  expect(events).toMatchObject([
    { type: "usage", totalsOnly: true },
    { type: "item-added", key: "1/compact/1", content: { status: "running", tokensBefore: null } },
    {
      type: "item-changed",
      key: "1/compact/1",
      content: { status: "done", tokensBefore: null, tokensAfter: 0 },
    },
    { outcome: "done" },
  ]);
  expect(raw.join("")).not.toContain("secret");
  expect(raw.filter((line) => line.includes('"summary":6'))).toHaveLength(2);
});

test("a refusal fails manual compaction, a stop leaves the unfinished item for cancellation", () => {
  const { pi, reply, events, send } = fixture();
  pi.compact();
  reply(0);
  reply(1, {}, { success: false, error: "refused" });
  expect(events.slice(1)).toMatchObject([
    { content: { status: "failed", error: "refused" } },
    { outcome: "failed" },
  ]);
  pi.compact();
  send({ type: "compaction_start", reason: "manual" });
  pi.interrupt();
  reply(3);
  reply(4);
  reply(2, {}, { success: false, error: "aborted" });
  expect(events.slice(3)).toMatchObject([
    { type: "usage", totalsOnly: true },
    { content: { status: "running" } },
    { outcome: "interrupted" },
  ]);
});

test("unreadable and oversized attachments fail starts and leave steers untaken", () => {
  const { pi, reply, events, commands, logs } = fixture();
  const image = {
    kind: "image",
    name: "n",
    mediaType: "image/png",
    path: "/missing",
    size: 5 * 1024 * 1024,
  } as const;
  pi.start("one", [image]);
  reply(0, initialState);
  pi.start("two", [image, image, image]);
  expect(events).toMatchObject([
    { outcome: "failed", error: expect.stringContaining("read") },
    { outcome: "failed", error: expect.stringContaining("too large") },
  ]);
  pi.start("third");
  reply(1, { disposition: "started" });
  pi.steer("a", "", [image]);
  pi.steer("b", "", [image, image, image]);
  expect(logs).toEqual([expect.stringContaining("read"), expect.stringContaining("too large")]);
  expect(commands.map((c) => c.type)).toEqual(["get_state", "prompt", "get_state"]);
});

test("a reply alone completes manual compaction exactly once even with a late event", () => {
  const { pi, reply, events, send } = fixture();
  pi.compact();
  reply(0);
  reply(1, { tokensBefore: 300, estimatedTokensAfter: 100 });
  send({ type: "compaction_end", reason: "manual", result: { tokensBefore: 200 } });
  expect(events).toMatchObject([
    { content: { status: "running" } },
    { content: { status: "done", tokensBefore: 300, tokensAfter: 100 } },
    { outcome: "done" },
  ]);
});

test("a late command list cannot replace a newer one", () => {
  const { pi, commands, events, reply, settle } = fixture(undefined, true);
  pi.start("first");
  reply(0);
  reply(2, { disposition: "started" });
  reply(3);
  settle();
  reply(4, { commands: [] });
  reply(1, { commands: [{ name: "obsolete" }] });
  expect(commands.map((c) => c.type)).toEqual([
    "get_state",
    "get_commands",
    "prompt",
    "get_state",
    "get_commands",
  ]);
  expect(events.filter((e) => e.type === "commands")).toEqual([{ type: "commands", commands: [] }]);
});

test.each(["interrupt", "close"] as const)(
  "%s during pending model restoration keeps the choice",
  async (action) => {
    const onModelFallback = vi.fn();
    const { pi, commands, reply } = fixture("ref", false, {
      model: "other/two/b",
      thinkingLevel: "high",
      onModelFallback,
    });
    pi.start("text");
    reply(0, initialState);
    await Promise.resolve();
    expect(commands.at(-1)).toMatchObject({ type: "set_model" });
    pi[action]();
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(onModelFallback).not.toHaveBeenCalled();
  },
);

test("a clamped thinking level fails before sending the prompt", () => {
  const { pi, commands, events, reply, closed } = fixture(undefined, false, {
    model: "example/one",
    thinkingLevel: "high",
  });
  pi.start("do not send");
  reply(0, initialState);
  expect(commands.map((c) => c.type)).toEqual(["get_state"]);
  expect(events).toMatchObject([
    { outcome: "failed", error: expect.stringContaining("thinking level") },
  ]);
  expect(closed()).toBe(1);
});

test("themed Pi status spends its character limit on visible text", () => {
  const f = fixture();
  const update = (statusText: string) =>
    f.send({ type: "extension_ui_request", method: "setStatus", statusKey: "turn", statusText });
  update("\x1b[38;5;5m●\x1b[39m\x1b[2m Turn 1\x1b[22;39m" + "a".repeat(152));
  update("\x1b[0m");
  expect(f.events).toEqual([
    { type: "pi-status", entries: ["● Turn 1" + "a".repeat(152)] },
    { type: "pi-status", entries: [] },
  ]);
  expect(f.commands).toHaveLength(0);
});

test("extension status updates independent keys without dialog responses or activity", () => {
  const f = fixture();
  const update = (statusKey: unknown, statusText?: unknown) =>
    f.send({ type: "extension_ui_request", method: "setStatus", statusKey, statusText });
  update("one", "Ready");
  f.running();
  update("two", "Second\nline");
  update("one", "First");
  update("one", null);
  update("one", 3);
  update(false, "Wrong");
  update("", "Missing");
  update("one", "");
  update("two");
  expect(f.events.filter((e) => e.type === "pi-status").map((e) => e.entries)).toEqual([
    ["Ready"],
    ["Ready", "Second line"],
    ["First", "Second line"],
    ["Second line"],
    [],
  ]);
  expect(f.drops).toHaveLength(4);
  expect(f.commands).toHaveLength(3);
  expect(f.events.every((e) => e.type === "pi-status" || e.type === "reference")).toBe(true);
  expect(f.raw.join("")).not.toContain("statusKey");
  for (let i = 0; i < 10; i++) update(String(i), "🦈".repeat(161));
  expect(f.events.at(-1)).toEqual({
    type: "pi-status",
    entries: Array(8).fill("🦈".repeat(159) + "…"),
  });
  f.pi.exited({ code: 0, signal: null });
  expect(f.events.slice(-2)).toEqual([
    { type: "pi-status", entries: [] },
    { type: "exited", code: 0, signal: null },
  ]);
});

test.each([undefined, "ref"])(
  "Pi accepts Fast before prompting with reference %s",
  async (reference) => {
    const speed = vi.fn(async (_fast: boolean) => true);
    const f = fixture(reference, false, {
      fast: true,
      speed,
      model: "openai/one",
      thinkingLevel: "medium",
    });
    f.pi.start("Hello");
    f.reply(0, {
      ...initialState,
      model: { ...firstModel, provider: "openai", api: "openai-responses" },
    });
    expect(f.commands).toHaveLength(1);
    expect(speed).toHaveBeenCalledWith(true);
    await vi.waitFor(() => expect(f.commands[1]?.type).toBe("prompt"));
  },
);

test("Pi refuses an unsupported tier before a prompt and clears the choice", async () => {
  const f = fixture(undefined, false, { fast: true });
  f.pi.start("Hello");
  f.reply(0, initialState);
  await Promise.resolve();
  expect(f.commands).toHaveLength(1);
  expect(f.events).toMatchObject([
    { type: "pi-fast-refused" },
    { outcome: "failed", error: "Fast mode is unavailable for this Pi model." },
  ]);
});

test("an unknown model cannot replace the current model on a Fast request", async () => {
  const f = fixture();
  f.pi.start("Hello");
  f.reply(0, initialState);
  f.reply(1, { disposition: "started" });
  f.reply(2, initialState);
  const change = f.pi.setModel("openai/missing", "low", true);
  f.reply(3, {}, { success: false, error: "Model not found: openai/missing" });
  expect(await change).toEqual({ outcome: "refused", text: "Model not found: openai/missing" });
  expect(f.closed()).toBe(0);
});

test("a refused speed change restores the last working model and speed", async () => {
  const speed = vi.fn(async (fast: boolean) => fast);
  const model = { ...firstModel, provider: "openai", api: "openai-responses" };
  const current = { ...initialState, model };
  const f = fixture(undefined, false, { fast: true, speed });
  f.pi.start("Hello");
  f.reply(0, current);
  await vi.waitFor(() => expect(f.commands[1]?.type).toBe("prompt"));
  f.reply(1, { disposition: "started" });
  f.reply(2, current);
  const change = f.pi.setModel("openai/one", "low", false);
  for (const [index, level] of [
    [3, "low"],
    [6, "medium"],
  ] as const) {
    await vi.waitFor(() => expect(f.commands[index]?.type).toBe("set_model"));
    f.reply(index, model);
    await Promise.resolve();
    f.reply(index + 1);
    await Promise.resolve();
    f.reply(index + 2, { ...current, thinkingLevel: level });
  }
  expect(await change).toEqual({
    outcome: "refused",
    text: "Pi did not accept the requested service tier.",
  });
  expect(speed.mock.calls).toEqual([[true], [false], [true]]);
  expect(f.closed()).toBe(0);
});

const dialog = { type: "extension_ui_request", id: "q", title: "Choose", method: "select" };

test.each([undefined, "", 1, "🐋".repeat(512) + "x"])(
  "a dialog with unusable id %# ends the session",
  (id) => {
    const f = fixture();
    f.running();
    f.send({ ...dialog, id, options: ["OK"] });
    expect(f.events.slice(1)).toMatchObject([{ type: "turn-ended", outcome: "failed" }]);
    expect(f.closed()).toBe(1);
    expect(f.commands).toHaveLength(3);
  },
);

test("a duplicate live dialog id fails the turn and cancels the original once", () => {
  const f = fixture();
  f.running();
  f.send({ ...dialog, method: "input", timeout: 1000 });
  f.send({ ...dialog, method: "confirm" });
  expect(f.events.slice(1)).toMatchObject([
    { type: "request" },
    { type: "turn-ended", outcome: "failed" },
  ]);
  expect(f.commands.slice(3)).toEqual([
    { type: "extension_ui_response", id: "q", cancelled: true },
  ]);
  expect(f.clock.pending).toBe(0);
  expect(f.closed()).toBe(1);
});

test.each([
  { title: "", method: "confirm" },
  { title: null, method: "editor" },
  { method: "input", placeholder: false },
  { method: "editor", prefill: [] },
  { method: "confirm", message: 1 },
  { method: "input", timeout: -1 },
  { method: "input", timeout: "2000" },
  {},
  { options: "one" },
  { options: [] },
  { options: [""] },
  { options: ["a", null] },
  { options: Array.from({ length: 17 }, (_, i) => String(i)) },
  { options: ["a", "a"] },
  { options: ["🐋".repeat(200) + "x", "🐋".repeat(200) + "y"] },
])("invalid dialog %# is cancelled with a notice and no request", (invalid) => {
  const f = fixture();
  f.running();
  f.send({ ...dialog, ...invalid });
  expect(f.commands.slice(3)).toEqual([
    { type: "extension_ui_response", id: "q", cancelled: true },
  ]);
  expect(f.events.slice(1)).toMatchObject([{ type: "item-added", content: { kind: "notice" } }]);
  expect(f.logs).toContain("Cancelled a Pi extension question");
  expect(f.clock.pending).toBe(0);
});

test("only recognised dialogs receive a response and notify remains a notice", () => {
  const f = fixture();
  f.running();
  for (const method of ["setTitle", "setStatus", "setWidget", "set_editor_text", "other", null])
    f.send({ ...dialog, method });
  f.send({ ...dialog, method: "notify", message: "Ready" });
  expect(f.drops).toHaveLength(6);
  expect(f.events.slice(1)).toMatchObject([
    { type: "item-added", content: { kind: "notice", text: "Ready" } },
  ]);
  expect(f.commands).toHaveLength(3);
});

test.each(["acceptance", "reply", "settlement", "stats"])(
  "Pi keeps the completed turn when its input closes before %s",
  (last) => {
    const { pi, input, events, reply, send, settle } = fixture();
    pi.start("exit");
    reply(0);
    if (last === "acceptance") input.end();
    reply(1, { disposition: "started" });
    if (last !== "acceptance") reply(2);
    if (last === "reply") input.end();
    send({ type: "message_start", message: { role: "assistant" } });
    send(delta);
    if (last !== "settlement") send({ type: "turn_end" });
    if (last === "settlement") input.end();
    settle();
    if (last === "stats") input.end();
    pi.exited({ code: 0, signal: null });
    expect(events).toContainEqual({ type: "reference", reference: "ref" });
    expect(events.some((event) => event.type === "item-added")).toBe(true);
    expect(events.slice(-2)).toEqual([
      { type: "turn-ended", outcome: "done" },
      { type: "exited", code: 0, signal: null },
    ]);
  },
);

test("a steer that finds the input closed never becomes pending", () => {
  const { pi, input, events, running, commands, reply } = fixture();
  running();
  pi.steer("first", "correction", []);
  expect(events.at(-1)).toEqual({ type: "message-pending", key: "first", pending: true });
  reply(3, {}, { success: false, error: "refused" });
  expect(events.at(-1)).toEqual({ type: "message-pending", key: "first", pending: false });
  input.end();
  pi.steer("next", "another correction", []);
  expect(commands.filter((command) => command.type === "steer")).toHaveLength(1);
  expect(events.slice(3)).toMatchObject([{ type: "turn-ended", outcome: "failed" }]);
});

test("a prompt that finds the input ended is told as untaken", () => {
  const { pi, input, events, running, settle } = fixture();
  running();
  settle();
  input.end();
  pi.start("next");
  expect(events.at(-1)).toEqual({
    type: "turn-ended",
    outcome: "failed",
    error: "Pi stopped answering. Send the message again.",
    untaken: true,
  });
});

test("a copy never continues in the conversation it was taken from", () => {
  const f = fixture(undefined, false, undefined, undefined, { reference: "source" });
  f.pi.start("aside");
  f.reply(0, { sessionId: "source" });
  expect(f.events).toMatchObject([{ type: "turn-ended", outcome: "failed" }]);
  expect(f.commands).toHaveLength(1);
  expect(f.closed()).toBe(1);
});

test("a copy of a conversation Pi cannot find is reported gone", () => {
  const f = fixture(undefined, false, undefined, undefined, { reference: "source" });
  f.pi.start("aside");
  f.pi.stderr("No session found matching 'source'");
  expect(f.events).toEqual([{ type: "conversation-gone" }]);
  expect(f.closed()).toBe(1);
});
