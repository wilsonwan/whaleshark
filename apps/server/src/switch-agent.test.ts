import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, onTestFinished, test, vi } from "vite-plus/test";
import type { AgentCheck, AgentAdapter, UsageEvent } from "./adapter.ts";
import { AttachmentStore } from "./attachments/store.ts";
import { CutOffStore } from "./cut-off.ts";
import { SessionStore } from "./session-store.ts";
import { maxHeldArchived, idleCloseMs, type Sessions } from "./sessions.ts";
import { everyMode, testAdapter } from "./test-sessions.ts";
import { temporaryFolder } from "./test-support.ts";
import { projectId, setup, tick } from "./tools/test-secrets.ts";
import { setup as tools } from "./tools/test-session-tools.ts";
import { usageReport } from "./usage/report.ts";
import { continueText } from "./usage/continuations.ts";

const done = { type: "turn-ended", outcome: "done" } as const;
const ready = { state: "ready", version: null } as const;
const available = { get: async () => ready };
const busy = { code: "session_busy", message: "Another change to this session is in progress." };
const subagents = {
  code: "session_busy",
  message: "Wait for subagents to finish, or stop them, before switching.",
};
const unavailable = {
  code: "agent_unavailable",
  message: "Whaleshark could not switch the agent. Try again.",
};
const expired = { code: "timed_out", message: "The agent switch took too long. Try again." };
const usage: UsageEvent = {
  type: "usage",
  input: 12,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  model: "same",
  cost: 10,
  reasoning: null,
  totals: { cost: "12", models: [] },
};
function barrier<T = void>() {
  let release!: (value: T) => void;
  let fail!: (error: Error) => void;
  const promise = new Promise<T>((resolve, reject) => {
    release = resolve;
    fail = reject;
  });
  return { release, fail, promise };
}
function scene(db?: ReturnType<typeof setup>["db"], dataDir?: string) {
  const other = testAdapter("other", everyMode.slice(0, 2), {
    commands: true,
    images: false,
    relayedServers: true,
    limitStop: true,
  });
  const second: AgentAdapter = { ...other.adapter, name: "Other agent", tools: "http" };
  const h = setup({ db, dataDir, others: [second], continueAfterLimit: true });
  Object.assign(h.adapter.capabilities, {
    commands: true,
    limitStop: true,
    subagents: true,
    stopSubagent: true,
  });
  const store = new SessionStore(h.db);
  const start = () =>
    h.sessions.start({ project: projectId, agent: "test", model: "large", thinkingLevel: "high" })
      .session.id;
  const change = (
    session: string,
    agent = "other",
    get: () => Promise<AgentCheck> = available.get,
  ) => h.sessions.switchAgent({ session, agent }, { get });
  const record = (session: string) => store.session(session)!;
  const prefix = (session: string) => {
    const item = h.items(session).findLast((item) => item.kind === "agent-switch");
    if (item?.kind !== "agent-switch") throw new Error("Missing switch");
    return item.handover + "\n\n";
  };
  const send = async (session: string, text = "next") => {
    h.sessions.send({ session, text });
    await tick();
  };
  return { ...h, record, other, start, change, prefix, send, second };
}

test("switching away from Pi drops its progress and ignores late updates", async () => {
  const pi = testAdapter("pi", everyMode);
  const { sessions, data } = setup({ others: [pi.adapter] });
  const { id: session } = sessions.start({ project: projectId, agent: "pi" }).session;
  sessions.send({ session, text: "Hello" });
  await tick();
  const { report } = pi.last().options;
  report({ type: "pi-status", entries: ["Waiting"] });
  report(done);
  expect(data(session)?.piStatus).toEqual(["Waiting"]);
  await sessions.switchAgent({ session, agent: "test" }, available);
  expect(data(session)?.piStatus).toBeUndefined();
  report({ type: "pi-status", entries: ["Late"] });
  expect(data(session)?.piStatus).toBeUndefined();
});

test("closing revokes the old grant and commits one switch before the directory change, retaining independent changes", async () => {
  const h = scene();
  const { sessions, other, clock } = h;
  const session = h.start();
  await h.send(session, "first");
  const old = h.last();
  const grant = h.tokens.ofSession(session)!;
  h.report({ type: "reference", reference: "private" });
  h.report({ type: "commands", commands: [] });
  h.report({ type: "context", used: 10, limit: 100 });
  h.report(done);
  h.report({ type: "context", used: 11, limit: 100 });
  expect(sessions.commands({ session }).known).toBe(true);
  const gate = barrier();
  h.gates.close = gate.promise;
  const changing = h.change(session);
  await tick();
  expect(grant.revoked).toBe(true);
  expect(h.record(session).reference).toBe("private");
  sessions.rename({ session, title: "mine" });
  sessions.pin({ session, pinned: true });
  sessions.markUnread({ session });
  const before = h.record(session);
  const events: string[] = [];
  sessions.subscribe({ session }, (event) => events.push(...event.items.map((item) => item.kind)));
  h.directory.subscribe(undefined, () => events.push("directory"));
  gate.release();
  await changing;
  expect(events).toEqual(["agent-switch", "directory"]);
  expect(old.closes).toBe(1);
  expect(other.opened).toEqual([]);
  old.options.report({ type: "reference", reference: "late" });
  old.options.report({ type: "commands", commands: [] });
  old.options.report({ type: "context", used: 50, limit: 100 });
  clock.advance(3000);
  expect(sessions.commands({ session })).toEqual({ known: false, commands: [] });
  expect(h.record(session)).toEqual({
    ...before,
    agent: "other",
    earlierAgents: [{ id: "test", name: "Test agent" }],
    mode: "accept-edits",
    model: null,
    thinkingLevel: null,
    context: null,
    reference: undefined,
    pendingHandover: 2,
    seq: 2,
  });
  expect(h.data(session)).toMatchObject({
    agent: "other",
    title: "mine",
    context: null,
    mode: "accept-edits",
    model: null,
    thinkingLevel: null,
  });
  expect(h.items(session).at(-1)).toMatchObject({
    kind: "agent-switch",
    from: { id: "test", name: "Test agent" },
    to: { id: "other", name: "Other agent" },
    leftOut: 0,
  });
  expect(() => sessions.compact({ session })).toThrow(
    "There is nothing to compact with this agent yet.",
  );
  h.projects.setTrust(projectId, "ask");
  await h.send(session, "/command");
  expect(other.opened).toHaveLength(0);
  h.answer(session, h.openRequest(session), { kind: "trust", trusted: false });
  await tick();
  const opened = other.last();
  expect(opened.options).toMatchObject({
    folder: "/srv/api",
    trusted: false,
    mode: "accept-edits",
    reference: undefined,
    model: null,
    thinkingLevel: null,
  });
  expect(opened.options.tools!.token).not.toBe(old.options.tools!.token);
  const prompt = h.prefix(session) + "/command";
  expect(opened.turns).toEqual([prompt]);
  opened.options.rawLog("x".repeat(5000) + JSON.stringify({ prompt }));
  opened.options.log(prompt);
  opened.options.drop(prompt);
  opened.options.rawLog("ordinary");
  expect(h.raw.join("")).toContain("ordinary");
  expect(h.raw.join("")).not.toContain("xxxxx");
  expect(h.logs.join("")).not.toContain("Whaleshark prepared");
  expect(h.logs.filter((text) => text.startsWith("Switched session"))).toHaveLength(1);
  expect(
    h
      .items(session)
      .filter((item) => item.kind === "user")
      .map((item) => item.text),
  ).toEqual(["first", "/command"]);
});

test.each(["mode-refused", "throw", "turn-ended"])(
  "a %s diagnostic cannot copy the prompt into logs or the failed turn",
  async (path) => {
    const h = scene();
    const session = h.start();
    await h.send(session, "history marker");
    h.report(done);
    await h.change(session);
    const prompt = h.prefix(session) + "new message";
    if (path === "throw") h.other.failures.turn = new Error(prompt);
    await h.send(session, "new message");
    if (path === "mode-refused") {
      h.other.report({ type: "mode-refused", mode: "ask", text: prompt });
      expect(h.sessions.conversation().modes.offers("other", "ask")).toBe(false);
      h.other.report(done);
    } else {
      if (path === "turn-ended")
        h.other.report({ type: "turn-ended", outcome: "failed", error: prompt });
      expect(h.items(session).at(-1)).toMatchObject({
        kind: "turn-end",
        error: "The agent could not complete the request.",
      });
      expect(h.record(session).pendingHandover).toBe(2);
    }
    expect([...h.logs, ...h.raw].join("\n")).not.toMatch(
      /Whaleshark prepared|history marker|new message/,
    );
  },
);

test.each(["failed", "refused"] as const)(
  "a %s mode change keeps an echoed handover out of its reply and log",
  async (outcome) => {
    const h = scene();
    const session = await h.started();
    h.report(done);
    await h.change(session);
    await h.send(session, "mode marker");
    h.other.report(done);
    h.other.manual.switches = true;
    const changing = h.sessions.setMode({ session, mode: "ask" });
    await tick();
    h.other.pending[0]!.settle({ outcome, text: h.other.last().turns[0]! });
    await expect(changing).rejects.toMatchObject({
      message: "The agent could not complete the request.",
    });
    expect(h.logs.join("\n")).not.toMatch(/Whaleshark prepared|mode marker/);
  },
);

test("the fixed prefix survives crash recovery, a reference, lost conversations and failed starts, until done before a drain", async () => {
  let h = scene();
  const session = await h.started();
  h.report({ type: "reference", reference: "old" });
  h.report(done);
  await h.change(session);
  const prefix = h.prefix(session);
  const restart = async () => {
    await h.sessions.close();
    h = scene(h.db);
  };
  await restart();
  h.other.failures.open = new Error("open");
  await h.send(session, "failed opening");
  expect(h.data(session)?.state).toBe("error");
  h.other.failures.open = undefined;
  h.other.failures.turn = new Error("start");
  await h.send(session, "failed start");
  expect(h.other.last().options.reference).toBeUndefined();
  h.other.report({ type: "reference", reference: "new" });
  await restart();
  await h.send(session, "interrupted");
  expect(h.other.last().options.reference).toBe("new");
  expect(h.other.last().turns).toEqual([prefix + "interrupted"]);
  await restart();
  await h.send(session, "lost");
  expect(h.other.last().options.reference).toBe("new");
  h.other.report({ type: "conversation-gone" });
  expect(h.items(session).at(-1)).toMatchObject({
    kind: "turn-end",
    error: expect.stringContaining("still carry the handover"),
  });
  await h.send(session, "stopped");
  expect(h.other.last().options.reference).toBeUndefined();
  const stop = h.sessions.stop({ session });
  h.other.report(done);
  await stop;
  h.sessions.send({ session, text: "retry", delivery: "steer" });
  await tick();
  h.other.report({ type: "reference", reference: "success" });
  h.sessions.send({ session, text: "steered", delivery: "steer" });
  const steer = h.other.last().steers[0]!;
  expect(steer.text).toBe("steered");
  h.other.report({ type: "message-taken", key: steer.key });
  h.sessions.send({ session, text: "queued", delivery: "queue" });
  expect(h.sessions.queue({ session }).entries[0]!.text).toBe("queued");
  h.other.report(done);
  await tick();
  expect(h.other.last().turns).toEqual([prefix + "stopped", prefix + "retry", "queued"]);
  expect(h.record(session).pendingHandover).toBeUndefined();
  h.other.report(done);
  await restart();
  await h.send(session, "ordinary");
  expect(h.other.last().options.reference).toBe("success");
  expect(h.other.last().turns).toEqual(["ordinary"]);
  h.other.report({ type: "conversation-gone" });
  await h.send(session, "fresh");
  expect(h.other.last().turns).toEqual(["fresh"]);
  h.other.report(done);
  await h.change(session, "test");
  await h.send(session, "back");
  expect(h.last().options.reference).toBeUndefined();
  expect(h.last().turns).toEqual([h.prefix(session) + "back"]);
  expect(h.prefix(session)).toContain('["Switch","Test agent","Other agent"]');
  expect(h.prefix(session).split("Whaleshark prepared")).toHaveLength(2);
});

test("a second pending switch replaces the first, and synchronous completion consumes exactly its own pointer", async () => {
  const h = scene();
  const session = h.start();
  await h.change(session);
  expect(h.data(session)?.earlierAgents).toEqual([{ id: "test", name: h.adapter.name }]);
  await h.change(session, "test");
  expect(h.data(session)?.earlierAgents).toEqual([{ id: "other", name: "Other agent" }]);
  expect(h.record(session).earlierAgents).toEqual(h.data(session)?.earlierAgents);
  expect(h.record(session).pendingHandover).toBe(2);
  const open = h.adapter.open.bind(h.adapter);
  h.adapter.open = async (options) => {
    const adapter = await open(options);
    return {
      ...adapter,
      startTurn(text, files) {
        const starting = adapter.startTurn(text, files);
        options.report(done);
        return starting;
      },
    };
  };
  await h.send(session, "only me");
  expect(h.last().turns).toEqual([h.prefix(session) + "only me"]);
  expect(h.data(session)?.title).toBe("only me");
  expect(h.record(session).pendingHandover).toBeUndefined();
  await h.send(session, "next");
  expect(h.last().turns.at(-1)).toBe("next");
});

test.each(["missing", "wrong destination", "invalid", "revised"])(
  "a %s handover fails the message without submitting it",
  async (problem) => {
    const h = scene();
    const session = h.start();
    await h.change(session);
    if (problem === "missing") h.db.exec("DELETE FROM timeline_items");
    else if (problem === "revised")
      h.db.exec("UPDATE timeline_items SET rev=2, body=json_set(body,'$.rev',2)");
    else
      h.db
        .prepare("UPDATE timeline_items SET body=json_set(body,?,?)")
        .run(problem === "invalid" ? "$.leftOut" : "$.to.id", problem === "invalid" ? -1 : "test");
    await h.send(session);
    expect(h.items(session).at(-1)).toMatchObject({
      kind: "turn-end",
      error: "Whaleshark could not read the handover for this agent.",
    });
    expect(h.other.last().turns).toEqual([]);
    expect(h.record(session).pendingHandover).toBe(1);
  },
);

test("completion before prompt submission cannot consume the pending handover", async () => {
  const h = scene();
  const session = h.start();
  await h.change(session);
  const open = h.second.open.bind(h.second);
  h.second.open = async (options) => {
    options.report(done);
    return open(options);
  };
  await h.send(session, "before submission");
  expect(h.other.last().turns).toEqual([]);
  expect(h.record(session).pendingHandover).toBe(1);
  await h.send(session, "retry");
  expect(h.other.last().turns).toEqual([h.prefix(session) + "retry"]);
});

test("consuming an earlier handover cannot clear a later switch", async () => {
  const h = scene();
  const session = h.start();
  await h.change(session);
  await h.change(session, "test");
  new SessionStore(h.db).consumeHandover(session, 1);
  expect(h.record(session).pendingHandover).toBe(2);
  const again = scene(h.db);
  await again.send(session);
  expect(again.last().turns).toEqual([again.prefix(session) + "next"]);
});

test("the old grant survives a build refusal, including a secret given after a matching history entry", async () => {
  const h = scene();
  const session = h.start();
  const value = "example-held-value";
  await h.send(session, "text " + value);
  const grant = h.tokens.ofSession(session)!;
  const ask = await h.ask(session);
  await expect(h.change(session, "test")).rejects.toMatchObject({ code: "invalid_params" });
  await expect(h.change(session, "absent")).rejects.toMatchObject({ code: "unknown_agent" });
  await expect(h.change(session)).rejects.toMatchObject({
    message: "Answer the open request before switching.",
  });
  h.answer(session, h.openRequest(session), { kind: "secret", value });
  await ask.result;
  h.report({ type: "reference", reference: "first" });
  await expect(h.change(session)).rejects.toMatchObject({
    message: "Wait for the agent to finish, or stop it, before switching.",
  });
  h.report(done);
  await expect(h.change(session)).rejects.toMatchObject(unavailable);
  expect(h.record(session).reference).toBe("first");
  expect(grant.revoked).toBe(false);
  expect(h.logs.join("")).not.toContain(value);
  h.clock.advance(idleCloseMs);
  await tick();
  await h.change(session);
  expect(h.prefix(session)).not.toContain("Registry token");
});

test("idle expiry during the destination check cannot bypass the old generation’s secrets", async () => {
  const h = scene();
  const session = h.start();
  const value = "held-before-idle";
  await h.send(session, "message " + value);
  const ask = await h.ask(session);
  h.answer(session, h.openRequest(session), { kind: "secret", value });
  await ask.result;
  h.report(done);
  h.clock.advance(idleCloseMs - 1);
  const gate = barrier<AgentCheck>();
  const switching = h.change(session, "other", () => gate.promise);
  await tick();
  h.clock.advance(1);
  await tick();
  expect(h.last().closes).toBe(1);
  gate.release(ready);
  await expect(switching).rejects.toMatchObject(busy);
  expect(h.record(session).agent).toBe("test");
  expect(h.items(session).some((item) => item.kind === "agent-switch")).toBe(false);
  expect([...h.raw, ...h.logs].join("")).not.toContain(value);
});

test.each(["Test agent", "Other agent"])(
  "active secrets in the display name %s prevent a switch",
  async (value) => {
    const h = scene();
    const session = await h.started();
    const ask = await h.ask(session);
    h.answer(session, h.openRequest(session), { kind: "secret", value });
    await ask.result;
    h.report(done);
    await expect(h.change(session)).rejects.toMatchObject(unavailable);
    expect(h.last().closes).toBe(0);
    expect(h.items(session).some((item) => item.kind === "agent-switch")).toBe(false);
  },
);

test("going back after a failed open keeps the new attachment across a switch", async () => {
  const { path, remove } = await temporaryFolder();
  onTestFinished(remove);
  const other = testAdapter("other");
  const h = setup({ copies: true, dataDir: path, others: [other.adapter] });
  const session = await h.started();
  h.report({ type: "reference", reference: "first" });
  h.report(done);
  await h.sessions.goBack({ session, item: h.items(session)[0]!.id });

  const folder = join(path, "attachments", "file");
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "sample.txt"), "hello");
  new AttachmentStore(h.db).insert({
    id: "file",
    name: "sample.txt",
    file: "sample.txt",
    kind: "file",
    size: 5,
    mediaType: null,
    since: h.clock.now(),
  });
  const send = { session, text: "second", attachments: ["file"] };
  h.failures.open = new Error("Cannot open");
  h.sessions.send(send);
  await tick();
  expect(h.data(session)).toMatchObject({ state: "error", wentBack: { files: false } });
  await h.sessions.goBack({ session, item: h.items(session)[0]!.id });
  await h.sessions.switchAgent({ session, agent: "other" }, available);
  h.sessions.send({ ...send, again: true });
  await tick();
  expect(other.last().turnAttachments).toMatchObject([[{ name: "sample.txt", size: 5 }]]);
});

test.each(["check", "close"])(
  "a claim during %s refuses overlapping operations and keeps an upload pending",
  async (stage) => {
    const { path, remove } = await temporaryFolder();
    onTestFinished(remove);
    const h = scene(undefined, path);
    const session = await h.started();
    h.report(done);
    const gate = barrier();
    if (stage === "close") h.gates.close = gate.promise;
    const change = h.change(session, "other", async () => {
      if (stage === "check") await gate.promise;
      return ready;
    });
    await tick();
    const attachments = new AttachmentStore(h.db);
    for (const kind of ["image", "file"] as const) {
      const folder = join(path, "attachments", kind);
      mkdirSync(folder, { recursive: true });
      writeFileSync(join(folder, kind), "12345");
      attachments.insert({
        id: kind,
        file: kind,
        name: kind,
        kind,
        size: 5,
        mediaType: kind === "image" ? "image/png" : null,
        since: h.clock.now(),
      });
    }
    for (const delivery of ["queue", "start", "steer"] as const)
      expect(() =>
        h.sessions.send({ session, text: "", delivery, attachments: ["image"] }),
      ).toThrow(busy.message);
    expect(() => h.sessions.compact({ session })).toThrow(busy.message);
    await expect(h.change(session, "absent")).rejects.toMatchObject(busy);
    await expect(h.sessions.archive({ session, archived: true })).rejects.toMatchObject(busy);
    await expect(h.sessions.stop({ session })).rejects.toMatchObject(busy);
    await expect(
      h.sessions.setModel({ session, model: null, thinkingLevel: null }),
    ).rejects.toMatchObject(busy);
    await expect(h.sessions.setMode({ session, mode: "ask" })).rejects.toMatchObject(busy);
    gate.release();
    await change;
    expect(() => h.sessions.send({ session, text: "", attachments: ["image"] })).toThrow(
      "does not take images",
    );
    expect(attachments.get("image")?.state).toBe("pending");
    h.sessions.send({ session, text: "", delivery: "queue", attachments: ["file"] });
    await tick();
    expect(h.other.last().turns).toEqual([h.prefix(session)]);
    expect(h.other.last().turnAttachments).toMatchObject([[{ name: "file", size: 5 }]]);
    expect(h.items(session).at(-1)).toMatchObject({
      kind: "user",
      text: "",
      attachments: [{ name: "file" }],
    });
  },
);

test("a stopped opening excludes another switch or open through its late close", async () => {
  const h = scene();
  const session = h.start();
  const opening = barrier();
  const closing = barrier();
  h.failures.hold = opening.promise;
  h.gates.close = closing.promise;
  await h.send(session);
  const stopped = h.sessions.stop({ session });
  h.clock.advance(5000);
  await stopped;
  await expect(h.change(session)).rejects.toMatchObject(busy);
  opening.release();
  await tick();
  await expect(h.change(session)).rejects.toMatchObject(busy);
  await h.send(session, "retry");
  expect(h.opened).toHaveLength(1);
  closing.release();
  await tick();
  expect(h.opened).toHaveLength(2);
  expect(h.last().turns).toEqual(["retry"]);
});

async function fillArchive(h: ReturnType<typeof scene>) {
  for (let i = 0; i <= maxHeldArchived; i++)
    await h.sessions.archive({ session: h.start(), archived: true });
}

test("an archived opening and its subsequent close exclude switches even under cache pressure", async () => {
  const h = scene();
  const session = h.start();
  const opening = barrier();
  const closing = barrier();
  h.failures.hold = opening.promise;
  h.gates.close = closing.promise;
  await h.send(session);
  const stopped = h.sessions.stop({ session });
  h.clock.advance(5000);
  await stopped;
  await h.sessions.archive({ session, archived: true });
  await fillArchive(h);
  await expect(h.change(session)).rejects.toMatchObject(busy);
  opening.release();
  await tick();
  await fillArchive(h);
  await expect(h.change(session)).rejects.toMatchObject(busy);
  expect(h.other.opened).toHaveLength(0);
  closing.release();
  await tick();
  await h.change(session);
  expect(h.record(session).agent).toBe("other");
});

test.each([10001, 30001])(
  "a close that finishes after %i ms cannot beat a delayed timer",
  async (ms) => {
    const h = scene();
    const session = await h.started();
    h.report(done);
    const gate = barrier();
    h.gates.close = gate.promise;
    const switching = h.change(session);
    await tick();
    expect(h.tokens.ofSession(session)).toBeUndefined();
    h.clock.jump(ms);
    gate.release();
    await expect(switching).rejects.toMatchObject(ms > 30000 ? expired : unavailable);
    expect(h.record(session).agent).toBe("test");
    await h.change(session);
  },
);

test.each(["failure", "timeout", "changed", "shutdown"])(
  "a close ending in %s does not commit or restore authority",
  async (end) => {
    const h = scene();
    const session = await h.started();
    h.report({ type: "reference", reference: "old" });
    h.report(done);
    const grant = h.tokens.ofSession(session)!;
    const gate = barrier();
    h.gates.close = gate.promise;
    const switching = h.change(session);
    await tick();
    expect(grant.revoked).toBe(true);
    if (end === "changed") h.sessions.addNotice(session, "cleanup", "cleanup");
    const shutdown = end === "shutdown" ? h.sessions.close() : undefined;
    if (end === "timeout") h.clock.advance(10000);
    else if (end === "failure") gate.fail(new Error("private close error"));
    else gate.release();
    await expect(switching).rejects.toMatchObject(
      end === "changed" ? busy : end === "shutdown" ? expired : unavailable,
    );
    if (end === "timeout") {
      await expect(h.change(session)).rejects.toMatchObject(busy);
      gate.release();
    }
    await shutdown;
    await tick();
    expect(h.record(session)).toMatchObject({ agent: "test", reference: "old" });
    expect(h.items(session).some((i) => i.kind === "agent-switch")).toBe(false);
    if (end !== "shutdown") {
      await h.send(session);
      expect(h.last().options.reference).toBe("old");
      expect(h.last().options.tools!.token).not.toBeUndefined();
    }
  },
);

test("only four calls hold histories, including while checking, and expired calls cannot close or commit", async () => {
  const h = scene();
  const session = await h.started();
  h.report(done);
  const gate = barrier<AgentCheck>();
  const calls = [session, h.start(), h.start(), h.start()].map((id) =>
    h.change(id, "other", () => gate.promise),
  );
  await tick();
  await expect(h.change(session)).rejects.toMatchObject(busy);
  await expect(h.change(h.start())).rejects.toMatchObject({
    code: "session_busy",
    message: "Four agent switches are in progress. Try again shortly.",
  });
  await expect(h.change("absent")).rejects.toMatchObject({ code: "not_found" });
  h.clock.advance(30000);
  await Promise.all(calls.map((call) => expect(call).rejects.toMatchObject(expired)));
  gate.release(ready);
  await tick();
  expect(h.last().closes).toBe(0);
  await h.change(session);
});

test("a signed-out destination leaves the old agent open", async () => {
  const h = scene();
  const session = await h.started();
  h.report(done);
  await expect(
    h.change(session, "other", async () => ({
      state: "signed-out",
      version: "1",
      message: "Sign in first",
    })),
  ).rejects.toMatchObject({ code: "agent_unavailable", message: "Sign in first" });
  expect(h.last().closes).toBe(0);
  expect(h.record(session).agent).toBe("test");
});

test("the switch rechecks holds after the old agent closes", async () => {
  const h = scene();
  const session = await h.started();
  h.report(done);
  const gate = barrier();
  h.gates.close = gate.promise;
  const change = h.change(session);
  await tick();
  expect(h.tokens.ofSession(session)).toBeUndefined();
  h.sessions.setHold(session, { reason: "wait", until: h.clock.now() + 10000 });
  gate.release();
  await expect(change).rejects.toMatchObject({
    message: "An agent holds this session working. Stop it before switching.",
  });
  expect(h.record(session).agent).toBe("test");
});

test("a hold or runtime mode refusal during the check wins before close", async () => {
  const h = scene();
  const session = await h.started();
  h.report(done);
  const gate = barrier<AgentCheck>();
  const change = h.change(session, "other", () => gate.promise);
  await tick();
  h.sessions.setHold(session, { reason: "wait", until: h.clock.now() + 10000 });
  gate.release(ready);
  await expect(change).rejects.toMatchObject({
    message: "An agent holds this session working. Stop it before switching.",
  });
  h.sessions.setHold(session, undefined);
  await expect(
    h.change(session, "other", async () => ({
      state: "missing",
      version: null,
      message: "Install it",
    })),
  ).rejects.toMatchObject({ code: "agent_unavailable", message: "Install it" });
  await expect(
    h.change(session, "other", async () => {
      for (const mode of ["ask", "accept-edits"] as const)
        h.sessions.conversation().modes.narrow("other", mode, "unavailable");
      return ready;
    }),
  ).rejects.toMatchObject({
    code: "mode_unavailable",
    message:
      "Other agent offers no mode with this session's permissions or fewer. Change the session's mode first.",
  });
  expect(h.last().closes).toBe(0);
});

test("a claim survives archived cache eviction and keeps a later title", async () => {
  const h = scene();
  const session = h.start();
  await h.sessions.archive({ session, archived: true });
  const gate = barrier<AgentCheck>();
  const switching = h.change(session, "other", () => gate.promise);
  await tick();
  await fillArchive(h);
  expect(() => h.sessions.send({ session, text: "after eviction" })).toThrow(busy.message);
  await expect(h.change(session, "absent")).rejects.toMatchObject(busy);
  await expect(h.sessions.archive({ session, archived: false })).rejects.toMatchObject(busy);
  h.sessions.rename({ session, title: "new" });
  gate.release(ready);
  await switching;
  expect(h.record(session)).toMatchObject({
    title: "new",
    archivedAt: h.clock.now(),
    agent: "other",
  });
  expect(h.sessions.read({ sessions: [session] }).sessions[0]?.data.title).toBe("new");
});

test("a failed transaction publishes nothing and preserves the previous handover and reference", async () => {
  const h = scene();
  const session = h.start();
  await h.change(session);
  await h.send(session);
  h.other.report({ type: "reference", reference: "keep" });
  h.other.report({ type: "turn-ended", outcome: "failed", error: "failed" });
  const before = h.record(session);
  const publish = vi.fn();
  h.sessions.subscribe({ session }, publish);
  h.db.exec(
    "CREATE TRIGGER refuse BEFORE UPDATE OF agent ON sessions BEGIN SELECT RAISE(ABORT,'rollback'); END",
  );
  await expect(h.change(session, "test")).rejects.toThrow("rollback");
  expect(h.record(session)).toEqual(before);
  expect(publish).not.toHaveBeenCalled();
  expect(h.failed).toHaveLength(1);
});

test("a switch keeps each accepted usage row with its agent, drops incomplete groups and resets running totals on every open", async () => {
  const h = scene();
  const session = await h.started();
  const old = h.last().options;
  h.report(usage);
  h.report({ ...done, usagePending: true });
  h.report({ ...usage, input: 1, late: true });
  h.report({ ...usage, input: 400, more: true });
  expect(h.sessions.usage.soFar(session)?.cost).toBe("12");
  await h.change(session);
  expect(h.sessions.usage.soFar(session)).toBeUndefined();
  await h.send(session);
  expect(h.other.last().options.usageSoFar).toBeUndefined();
  old.report({ ...usage, input: 500, late: true });
  h.other.report({ ...usage, input: 3, totals: { cost: "2", models: [] } });
  h.other.report(done);
  await h.change(session, "test");
  await h.send(session);
  expect(h.last().options.usageSoFar).toBeUndefined();
  h.report({ ...usage, input: 2 });
  h.report(done);
  const again = scene(h.db);
  const range = {
    by: "session",
    since: h.clock.now() - 1,
    until: h.clock.now() + 1,
    offset: 0,
  } as const;
  const report = await usageReport(again.sessions.usage, range);
  expect(report.totals).toMatchObject({ turns: 3, input: 18, reportedCostMicros: 40 });
  expect(report.rows).toMatchObject([
    { session, title: "go", agent: "test", turns: 2, input: 15 },
    { session, title: "go", agent: "other", turns: 1, input: 3 },
  ]);
  expect((await usageReport(again.sessions.usage, { ...range, agent: "other" })).totals.input).toBe(
    3,
  );
});

test.each([true, false])(
  "a due reset waits for the switch outcome (success %s) and rechecks the stored time",
  async (success) => {
    const h = scene();
    const session = await h.started();
    const resetsAt = h.clock.now() + 1000;
    h.report({ type: "turn-ended", outcome: "failed", error: "limit", limit: { resetsAt } });
    h.clock.advance(60999);
    const gate = barrier<AgentCheck>();
    const change = h.change(session, "other", () => gate.promise);
    await tick();
    h.clock.advance(1);
    await tick();
    expect(h.data(session)?.state).toBe("error");
    gate.release(success ? ready : { state: "missing", message: "not ready", version: null });
    if (success) await change;
    else await expect(change).rejects.toMatchObject({ code: "agent_unavailable" });
    await tick();
    expect(h.other.opened).toHaveLength(0);
    expect(h.record(session)).toMatchObject({
      continueAt: null,
      continueCount: success ? 0 : 1,
      limit: undefined,
    });
    expect(h.last().turns).toEqual(success ? ["go"] : ["go", continueText]);
    if (success) {
      expect(scene(h.db).data(session)?.limitWait).toBeNull();
      await h.send(session);
      h.other.report({
        type: "turn-ended",
        outcome: "failed",
        error: "limit",
        limit: { resetsAt: h.clock.now() + 1000 },
      });
      h.clock.advance(61000);
      await tick();
      expect(h.other.last().turns.at(-1)).toBe(h.prefix(session) + continueText);
      expect(h.items(session).at(-1)).toMatchObject({
        kind: "user",
        automatic: "limit-reset",
        text: continueText,
      });
    }
  },
);

test("compaction, mode, model and each stored queue kind exclude a switch", async () => {
  const h = scene();
  const session = await h.started();
  h.report(done);
  h.sessions.compact({ session });
  await tick();
  await expect(h.change(session)).rejects.toMatchObject({
    message: "Wait for the agent to finish, or stop it, before switching.",
  });
  h.report(done);
  h.manual.switches = h.manual.modelSwitches = true;
  const mode = h.sessions.setMode({ session, mode: "ask" });
  await tick();
  await expect(h.change(session)).rejects.toMatchObject(busy);
  const model = h.sessions.setModel({ session, model: null, thinkingLevel: null });
  await tick();
  await expect(h.change(session)).rejects.toMatchObject(busy);
  h.pending[0]!.settle({ outcome: "switched" });
  await mode;
  await expect(h.change(session)).rejects.toMatchObject(busy);
  h.pendingModels[0]!.settle({ outcome: "switched" });
  await model;
  const store = new SessionStore(h.db);
  for (const kind of ["held", "steer", "pending", "follow-up"] as const) {
    store.appendEntry(session, { id: kind, at: 1, kind, text: "keep" });
    await expect(h.change(session)).rejects.toMatchObject({
      code: "session_busy",
      message: "Send or remove the queued messages before switching.",
    });
    expect(store.queueWithTexts(session)[0]?.text).toBe("keep");
    store.removeEntry(session, kind);
  }
  expect(h.last().closes).toBe(0);
  await h.change(session);
});

test("an adapter task and its outstanding stop outlive the turn, and adapters cannot forge switches", async () => {
  const h = scene();
  const session = await h.started();
  const task = {
    kind: "subagent",
    name: null,
    description: "",
    duration: null,
    status: "running",
    result: null,
    resultCut: false,
    depth: 1,
    progress: null,
  };
  const forged = {
    kind: "agent-switch",
    from: { id: "test", name: "old" },
    to: { id: "other", name: "new" },
    handover: "bad",
    leftOut: 0,
  };
  h.report({ type: "item-added", key: "fake", content: forged });
  h.report({ type: "item-added", key: "child", content: task });
  h.report({ type: "item-changed", key: "child", content: forged });
  h.report(done);
  expect(h.items(session).map((i) => i.kind)).toEqual(["user", "subagent"]);
  await expect(h.change(session)).rejects.toMatchObject(subagents);
  const stop = h.sessions.stopSubagent({ session, item: h.items(session).at(-1)!.id });
  h.report({ type: "item-changed", key: "child", content: { ...task, status: "stopped" } });
  await expect(h.change(session)).rejects.toMatchObject(subagents);
  h.stops[0]!.resolve({ outcome: "stopped" });
  await stop;
  await h.change(session);
  expect(h.prefix(session)).toContain('["Subagent","stopped"]');
});

function switchTo(sessions: Sessions, session: string, agent = "limited") {
  return sessions.switchAgent({ session, agent }, available);
}

test("a parent switch respects child reservations, active descendants and ceilings independently of top-level launches", async () => {
  const h = tools();
  const { sessions, caller } = h;
  const reservation = sessions.conversation().reserveChild(caller, new AbortController().signal);
  await expect(switchTo(sessions, caller)).rejects.toMatchObject(subagents);
  reservation.release();
  const child = async (parent: string) => {
    const result = await h.result<{ session: { id: string } }>(
      "subagent_start",
      { text: "work" },
      parent,
    );
    await tick();
    return result.session.id;
  };
  const first = await child(caller);
  await expect(switchTo(sessions, caller)).rejects.toMatchObject(subagents);
  const second = await child(first);
  const finish = (id: string) =>
    h.agent.opened.findLast((o) => o.options.sessionId === id)!.options.report(done);
  finish(first);
  await tick();
  finish(caller);
  await tick();
  await expect(switchTo(sessions, caller)).rejects.toMatchObject(subagents);
  finish(second);
  await tick();
  finish(first);
  await tick();
  finish(caller);
  await tick();
  const launched = (await h.launch()).session.id;
  await tick();
  await switchTo(sessions, caller);
  await tick();
  expect(h.data(launched)).toMatchObject({
    startedBy: caller,
    parent: null,
    state: "working",
    mode: "accept-edits",
  });
  const stored = new SessionStore(h.db);
  expect(stored.session(first)?.mode).toBe("ask");
  expect(stored.session(second)?.mode).toBe("ask");
  expect(h.data(first)).toMatchObject({ startedBy: caller, parent: caller, mode: "ask" });
  expect(h.data(second)).toMatchObject({ parent: first, mode: "ask" });
  await expect(switchTo(sessions, first, "high")).rejects.toMatchObject({
    code: "mode_unavailable",
  });
  await switchTo(sessions, first);
  await h.result("subagent_send", { session: first, text: "again" });
  await vi.waitFor(() => expect(h.limited.last().turns[0]).toMatch(/<\/record>\n\nagain$/));
  expect(h.limited.last().options.mode).toBe("ask");
  expect(sessions.fetch({ session: first }).items.at(-1)).toMatchObject({
    kind: "user",
    from: { session: caller },
    text: "again",
  });
});

function family() {
  const seed = scene();
  const parent = seed.start();
  const child = seed.start();
  seed.db
    .prepare("UPDATE sessions SET parent_id=?,started_by=? WHERE id=?")
    .run(parent, parent, child);
  return { parent, child, db: seed.db };
}

test("a restored child's higher stored mode stays under the effective parent ceiling", async () => {
  const { db, parent, child } = family();
  new SessionStore(db).setMode(parent, "ask");
  const h = scene(db);
  expect(h.record(child).mode).toBe("full-access");
  await h.change(child);
  expect(h.record(child).mode).toBe("ask");
});

test("a descendant hold excludes the parent switch without a live turn", async () => {
  const { db, parent, child } = family();
  const h = scene(db);
  h.sessions.setHold(child, { reason: "held", until: h.clock.now() + 10000 });
  await expect(h.change(parent)).rejects.toMatchObject(subagents);
  h.sessions.setHold(child, undefined);
  await h.change(parent);
});

test("a tree stop excludes switching an idle parent until the child has settled", async () => {
  const { db, parent, child } = family();
  const h = scene(db);
  await h.send(child);
  const stopping = h.sessions.stop({ session: parent });
  await expect(h.change(parent)).rejects.toMatchObject(busy);
  h.report(done);
  await stopping;
  await h.change(parent);
});

test.each(["parent", "child"])(
  "a %s switch blocks a switch in the other direction",
  async (first) => {
    const { db, parent, child } = family();
    const h = scene(db);
    const gate = barrier<AgentCheck>();
    const [target, other] =
      first === "parent" ? ([parent, child] as const) : ([child, parent] as const);
    const switching = h.change(target, "other", () => gate.promise);
    await tick();
    const get = vi.fn(available.get);
    await expect(h.change(other, "other", get)).rejects.toMatchObject(busy);
    expect(get).not.toHaveBeenCalled();
    if (first === "child")
      await expect(h.sessions.setMode({ session: parent, mode: "ask" })).rejects.toMatchObject(
        busy,
      );
    else expect(() => h.sessions.send({ session: child, text: "later" })).toThrow(busy.message);
    gate.release(ready);
    await switching;
    expect(h.record(other).agent).toBe("test");
  },
);

test("tool sends and starts respect the claim before delivering anything", async () => {
  const h = tools();
  const gate = barrier<AgentCheck>();
  const session = h.caller;
  const change = h.sessions.switchAgent({ session, agent: "limited" }, { get: () => gate.promise });
  const caller = h.start();
  for (const [name, args, source] of [
    ["session_send", { session, text: "go" }, caller],
    ["session_set_model", { session, model: null }, caller],
    ["subagent_start", { text: "go" }, session],
  ] as const)
    expect(await h.call(name, args, source)).toMatchObject({
      error: expect.stringMatching(/^session_busy:/),
    });
  gate.release(ready);
  await change;
  expect(h.sessions.fetch({ session }).items.map((i) => i.kind)).toEqual(["agent-switch"]);
  expect(h.agent.opened).toHaveLength(0);
});

test("a worktree presence check holds the claim, a removal excludes it, and missing or removed worktrees refuse", async () => {
  const gate = barrier<boolean>();
  let present = false;
  const h = tools({ isFolder: async () => present || gate.promise });
  const { sessions } = h;
  h.db.exec(
    "INSERT INTO worktrees (id,project_id,session_id,repository,folder,session_folder,branch,base,base_commit,state,created,removed) VALUES ('tree','p',NULL,'/repo','/tree','/tree','topic','{}','head','creating',0,NULL)",
  );
  const session = sessions.start(
    { project: "p", agent: "test" },
    {
      id: "tree",
      branch: "topic",
      state: "ready",
      folder: "/tree",
      sessionFolder: "/tree",
      repository: "/repo",
    },
  ).session.id;
  const switching = switchTo(sessions, session);
  await tick();
  await expect(
    sessions.removeWorktree(session, async () => ({ removed: true })),
  ).rejects.toMatchObject(busy);
  expect(() =>
    sessions.inWorktree(session, () => sessions.send({ session, text: "race" })),
  ).toThrow(busy.message);
  gate.release(false);
  await expect(switching).rejects.toMatchObject({ code: "worktree_missing" });
  present = true;
  await switchTo(sessions, session);
  const removal = barrier<{ removed: boolean }>();
  const removing = sessions.removeWorktree(session, () => removal.promise);
  await expect(switchTo(sessions, session, "test")).rejects.toMatchObject(busy);
  removal.release({ removed: true });
  await removing;
  await expect(switchTo(sessions, session, "test")).rejects.toMatchObject({
    code: "worktree_removed",
  });
});

test.each(["mode", "model"])(
  "an unsettled %s change excludes switching after its caller timed out",
  async (kind) => {
    const h = scene();
    const session = await h.started();
    h.report(done);
    h.manual.switches = h.manual.modelSwitches = true;
    const switching =
      kind === "mode"
        ? h.sessions.setMode({ session, mode: "ask" })
        : h.sessions.setModel({ session, model: null, thinkingLevel: null });
    await tick();
    h.clock.advance(10000);
    await expect(switching).rejects.toMatchObject({ code: "timed_out" });
    await expect(h.change(session)).rejects.toMatchObject(busy);
    (h.pending[0] ?? h.pendingModels[0])!.settle({ outcome: "refused", text: "unavailable" });
    await tick();
    await h.change(session);
  },
);

test("the overall deadline expires during close even when the close has time left", async () => {
  const h = scene();
  const session = await h.started();
  h.report(done);
  const check = barrier<AgentCheck>();
  const close = barrier();
  h.gates.close = close.promise;
  const pending = h.change(session, "other", () => check.promise);
  await tick();
  h.clock.advance(25000);
  check.release(ready);
  await tick();
  expect(h.tokens.ofSession(session)).toBeUndefined();
  h.clock.advance(5000);
  await expect(pending).rejects.toMatchObject(expired);
  await expect(h.change(session)).rejects.toMatchObject(busy);
  close.release();
  await tick();
  expect(h.record(session).agent).toBe("test");
  await h.change(session);
});

test("a crash after the resume reference but before submission keeps the prefix and only retries the new message", async () => {
  const h = scene();
  const session = h.start();
  await h.change(session);
  const gate = barrier();
  const open = h.second.open.bind(h.second);
  h.second.open = async (options) => {
    options.report({ type: "reference", reference: "early" });
    await gate.promise;
    return open(options);
  };
  await h.send(session, "lost before submission");
  expect(h.record(session)).toMatchObject({ pendingHandover: 1, reference: "early" });
  const shutdown = h.sessions.close();
  gate.release();
  await shutdown;
  expect(h.other.last().turns).toEqual([]);
  const restarted = scene(h.db);
  await restarted.send(session, "new message");
  expect(restarted.other.last().options.reference).toBe("early");
  const [prompt] = restarted.other.last().turns;
  expect(prompt).toContain("may not have reached you:\n\nlost before submission\n\n");
  expect(prompt?.endsWith(h.prefix(session) + "new message")).toBe(true);
});

test("a move and an agent switch claim the same session in both directions", async () => {
  const h = scene();
  const id = h.start();
  const release = h.sessions.claimMove(id);
  await expect(h.change(id)).rejects.toMatchObject(busy);
  release();
  const gate = barrier<AgentCheck>();
  const switching = h.change(id, "other", () => gate.promise);
  expect(() => h.sessions.claimMove(id)).toThrow(busy.message);
  gate.release(ready);
  await switching;
  h.sessions.claimMove(id)();
});

test.each([false, true])(
  "starting anew keeps the queue and settings, with summary %s",
  async (giveSummary) => {
    const h = scene();
    const session = h.start();
    const anew = () => h.sessions.switchAgent({ session, agent: "test", giveSummary }, available);
    await h.send(session, "old work");
    const first = h.last();
    h.report({ type: "reference", reference: "old" });
    h.report(usage);
    h.report({ type: "context", used: 15, limit: 100 });
    await expect(anew()).rejects.toMatchObject({ code: "session_busy" });
    h.sessions.send({ session, text: "queued", delivery: "queue" });
    h.report({ type: "turn-ended", outcome: "failed", error: "stopped" });
    const queue = h.sessions.queue({ session });
    expect(queue.entries[0]?.text).toBe("queued");
    await expect(
      h.sessions.switchAgent({ session, agent: "other", giveSummary }, available),
    ).rejects.toMatchObject({ code: "invalid_params" });
    await anew();
    expect(first.closes).toBe(1);
    expect(h.opened).toHaveLength(1);
    const marker = h.items(session).at(-1);
    expect(marker).toMatchObject({
      kind: "agent-switch",
      from: { id: "test" },
      to: { id: "test" },
      handover: giveSummary
        ? expect.stringContaining("old work")
        : "Started the agent anew without a summary.",
    });
    expect(h.items(session)[0]).toMatchObject({ kind: "user", text: "old work" });
    expect(h.record(session)).toMatchObject({
      model: "large",
      thinkingLevel: "high",
      mode: "full-access",
      context: null,
      reference: undefined,
    });
    await h.sessions.close();
    const next = scene(h.db);
    expect(next.sessions.queue({ session })).toEqual(queue);
    next.sessions.sendQueued({ session, entry: queue.entries[0]!.id });
    await tick();
    expect(next.last().options).toMatchObject({
      folder: "/srv/api",
      model: "large",
      thinkingLevel: "high",
      mode: "full-access",
      reference: undefined,
    });
    expect(next.last().options.usageSoFar).toBeUndefined();
    expect(next.last().turns).toEqual([(giveSummary ? next.prefix(session) : "") + "queued"]);
    next.report({ ...usage, input: 3 });
    next.report(done);
    await next.send(session);
    expect(next.last().turns.at(-1)).toBe("next");
    const report = await usageReport(next.sessions.usage, {
      by: "session",
      since: h.clock.now() - 1,
      until: next.clock.now() + 1,
      offset: 0,
    });
    expect(report.totals).toMatchObject({ input: 15, reportedCostMicros: 20 });
  },
);

test("starting anew refuses a change of permission mode before closing the agent", async () => {
  const h = scene();
  const session = h.start();
  await h.send(session);
  h.report(done);
  h.sessions.conversation().modes.narrow("test", "full-access", "unavailable");
  await expect(
    h.sessions.switchAgent({ session, agent: "test", giveSummary: false }, available),
  ).rejects.toMatchObject({ code: "mode_unavailable" });
  expect(h.last().closes).toBe(0);
  expect(h.record(session).mode).toBe("full-access");
});

test("starting anew discards both a pending summary and a notice of interrupted work", async () => {
  const h = scene();
  const session = await h.started();
  h.report(done);
  await h.sessions.switchAgent({ session, agent: "test", giveSummary: true }, available);
  await h.sessions.close();
  const interrupted = new CutOffStore(h.db);
  interrupted.setTurn(session, "told");
  const next = scene(h.db);
  await next.sessions.switchAgent({ session, agent: "test", giveSummary: false }, available);
  await next.send(session, "fresh");
  expect(next.last().turns).toEqual(["fresh"]);
});

test.each([false, true])(
  "there is nothing to compact before the first message after starting anew (summary %s)",
  async (giveSummary) => {
    const h = scene();
    const session = await h.started();
    h.report(done);
    await h.sessions.switchAgent({ session, agent: "test", giveSummary }, available);
    expect(() => h.sessions.compact({ session })).toThrow(
      "There is nothing to compact with this agent yet.",
    );
    expect(h.opened).toHaveLength(1);
    await h.send(session);
    h.report(done);
    h.sessions.compact({ session });
    await tick();
    expect(h.opened).toHaveLength(2);
  },
);
