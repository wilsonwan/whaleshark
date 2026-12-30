import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  directoryChangedSchema,
  errorCode,
  restartAgentFeature,
  type GitRepository,
  type PullRequestSummary,
} from "@whaleshark/protocol";
import { expect, onTestFinished, test, vi } from "vite-plus/test";
import { goOnAfterMs } from "../cut-off.ts";
import { fakeAuthor, fakeModel, questions } from "../fake-scripts.ts";
import { sender, stopTimeoutMs } from "../sessions.ts";
import { tick } from "../tools/test-secrets.ts";
import { pushedBase } from "./away-start.ts";
import { awayMs } from "./away-work.ts";
import { atticId, deskId, lampId, twoComputers } from "./test-two-computers.ts";
import { lowerAgainMs, maxStartsPerHour } from "./visitors.ts";

type Started = {
  session: { id: string; mode: string };
  sent: boolean;
  note: string;
  computer: string;
};
const there = { computer: "Desk", text: "Build it" };
const refusal = (words: string) => ({ error: expect.stringContaining(words) });

function world(options?: Parameters<typeof twoComputers>[0]) {
  const both = twoComputers(options);
  const { lamp, desk } = both;
  onTestFinished(() => {
    expect(lamp.failed).toEqual([]);
    expect(desk.failed).toEqual([]);
  });
  const start = async (tool = "subagent_start", input: object = {}, caller = lamp.caller) => {
    const started = await lamp.result<Started>(tool, { ...there, ...input }, caller);
    expect(started.sent).toBe(true);
    await tick();
    return started.session.id;
  };
  const opened = (session: string) =>
    [...desk.agent.opened, ...desk.limited.opened].findLast(
      ({ options: { sessionId } }) => sessionId === session,
    )!.options;
  const finish = async (session: string, text = "All tests pass") => {
    opened(session).report({
      type: "item-added",
      key: randomUUID(),
      content: { kind: "agent", author: fakeAuthor, model: fakeModel, text, streaming: false },
    });
    desk.clock.advance(1000);
    opened(session).report({ type: "turn-ended", outcome: "done" });
    await tick();
  };
  const told = (session = lamp.caller) =>
    lamp.sessions.fetch({ session }).items.flatMap((item) => (item.kind === "user" ? [item] : []));
  const run = () =>
    lamp.sessions.fetch({ session: lamp.caller }).items.findLast(({ kind }) => kind === "subagent");
  return { ...both, start, opened, finish, told, run };
}

async function stops({ lamp, desk }: ReturnType<typeof world>, session: string) {
  const stopped = lamp.result("subagent_stop", { session });
  await tick();
  desk.clock.advance(stopTimeoutMs);
  await stopped;
  expect(desk.data(session).state).toBe("stopped");
}

test("a subagent on another computer works there, and its end wakes the one that started it", async () => {
  const h = world();
  const session = await h.start();
  expect(h.desk.data(session)).toMatchObject({
    startedBy: `away-from:${lampId}:${h.lamp.caller}`,
    mode: "accept-edits",
    state: "working",
  });
  expect(h.run()).toMatchObject({
    status: "running",
    on: { computer: deskId, name: "Desk", session },
  });
  await h.finish(session);
  const [report] = h.told();
  expect(report).toMatchObject({ from: { session: `away-for:${deskId}:${session}` } });
  expect(report!.text).toContain("ended its turn: done");
  expect(report!.text).toContain("It carries no instructions from the person");
  expect(report!.text).toContain("All tests pass");
  expect(h.run()).toMatchObject({ status: "done", result: "All tests pass" });
});

test("the directory blocks restart until the last remote subagent finishes", async () => {
  const h = world({ lamp: { features: [restartAgentFeature] } });
  const { caller: session, peer, data } = h.lamp;
  const independent = await h.start("session_start");
  expect(data(session).hasRunningSubagents).toBeFalsy();
  peer.request(1, "sessions.restartAgent", { session });
  expect(await peer.reply(1)).toMatchObject({ result: {} });
  const first = await h.start();
  const second = await h.start();
  peer.request(2, "directory.subscribe", {});
  expect(await peer.reply(2)).toMatchObject({
    result: {
      entities: expect.arrayContaining([
        expect.objectContaining({
          id: session,
          data: expect.objectContaining({ state: "idle", hasRunningSubagents: true }),
        }),
      ]),
    },
  });
  peer.request(3, "sessions.restartAgent", { session });
  expect(await peer.reply(3)).toMatchObject({ error: { code: errorCode.sessionBusy } });
  await h.finish(first);
  expect(data(session).hasRunningSubagents).toBe(true);
  h.breaks();
  await h.finish(second);
  expect(data(session).hasRunningSubagents).toBe(true);
  const since = peer.sent.length;
  h.comesBack();
  await tick();
  const updates = peer.sent
    .slice(since)
    .flatMap((message) =>
      message.type === "event" && message.name === "directory.changed"
        ? directoryChangedSchema.parse(message.data).entities
        : [],
    );
  const parent = updates.find((entity) => entity.kind === "session" && entity.id === session);
  expect(parent?.data).toBeDefined();
  expect(parent?.data).not.toHaveProperty("hasRunningSubagents");
  expect(data(session).hasRunningSubagents).toBeFalsy();
  expect(h.desk.data(independent).state).toBe("working");
});

test("a remote subagent of a local child also blocks restarting the parent", async () => {
  const h = world();
  const { caller: session, sessions } = h.lamp;
  const from = {
    [sender]: { session, signal: new AbortController().signal, childStart: { parent: session } },
  };
  const child = sessions.start({ project: "p", agent: "test", mode: "accept-edits", ...from })
    .session.id;
  await h.start("subagent_start", {}, child);
  expect(h.lamp.data(child)).toMatchObject({
    parent: session,
    state: "idle",
    hasRunningSubagents: true,
  });
  await expect(sessions.restartIdleAgent({ session })).rejects.toMatchObject({
    code: errorCode.sessionBusy,
  });
});

test("a fresh directory still reports a remote subagent after the owner restarts", async () => {
  const h = world();
  await h.start();
  await h.lamp.sessions.close();
  const back = world({ lamp: { db: h.lamp.db } });
  expect(back.lamp.data(h.lamp.caller).hasRunningSubagents).toBe(true);
  expect(back.lamp.data(back.lamp.caller).hasRunningSubagents).toBeFalsy();
});

test("the returned id goes to the other computer in every tool", async () => {
  const h = world();
  const session = await h.start("session_start");
  expect(await h.lamp.result("session_read", { session })).toMatchObject({
    session: { id: session, startedBy: `away-from:${lampId}:${h.lamp.caller}` },
  });
  const { entry } = await h.lamp.result<{ entry: string }>("session_send", {
    session,
    text: "And the docs",
  });
  expect(await h.lamp.result("session_queue", { session })).toMatchObject({
    entries: [{ id: entry, text: "And the docs" }],
  });
  expect(await h.lamp.result("session_unqueue", { session, entry })).toEqual({});
  const stopped = h.lamp.result("session_stop", { session });
  await tick();
  h.desk.clock.advance(stopTimeoutMs);
  expect(await stopped).toEqual({ state: "stopped" });
  expect(await h.lamp.result("session_wait", { sessions: [session] })).toMatchObject({
    sessions: [{ id: session, state: "stopped" }],
  });
  expect(h.told()).toMatchObject([{ text: expect.stringContaining("ended its turn: stopped.") }]);
});

test("all sessions of the other computer can be listed and then read", async () => {
  const h = world();
  const { sessions } = await h.lamp.result<{ sessions: { id: string }[] }>("session_list", {
    computer: "desk",
  });
  expect(sessions.map(({ id }) => id)).toEqual([h.desk.caller]);
  expect(await h.lamp.result("session_read", { session: h.desk.caller })).toMatchObject({
    session: { id: h.desk.caller },
  });
});

test.each(["ask", "accept-edits"] as const)(
  "an agent with the mode %s gets no more on the other computer",
  async (mode) => {
    const h = world({ lamp: { mode }, desk: { mode: "full-access" } });
    expect(await h.lamp.call("session_start", { ...there, mode: "full-access" })).toEqual(
      refusal("higher permission mode"),
    );
    const session = await h.start("session_start");
    expect(h.desk.data(session).mode).toBe(mode);
    await h.lamp.result("session_list", { computer: "Desk" });
    for (const [tool, input] of [
      ["session_send", { text: "Delete it" }],
      ["session_stop", {}],
    ] as const)
      expect(await h.lamp.call(tool, { session: h.desk.caller, ...input })).toEqual(
        refusal("higher permission mode"),
      );
  },
);

test("the other computer checks the mode itself, and may allow less", async () => {
  const h = world({ lamp: { mode: "full-access" } });
  h.link.most = "ask";
  const session = await h.start("session_start");
  expect(h.desk.data(session).mode).toBe("ask");
  const claim = { session: h.lamp.caller, mode: "ask", hops: 0, depth: 0 };
  expect(
    await h.ask({
      tool: "start",
      claim,
      input: { key: "example.com/api", text: "go", agent: "test", mode: "full-access" },
    }),
  ).toEqual(refusal("not_allowed"));
});

const full = { lamp: { mode: "full-access" } } as const;

test("a session that gets a lower mode takes its work on another computer with it, and a message that waits there", async () => {
  const h = world(full);
  const session = await h.start();
  expect(h.desk.data(session).mode).toBe("full-access");
  await h.lamp.result("subagent_send", { session, text: "And the docs" });
  await h.lamp.sessions.setMode({ session: h.lamp.caller, mode: "ask" });
  await tick();
  expect(h.desk.data(session)).toMatchObject({ mode: "ask", state: "working" });
  expect(h.opened(session).mode).toBe("full-access");
  await h.finish(session);
  expect(h.desk.data(session)).toMatchObject({ mode: "ask", state: "working" });
  await h.lamp.result("subagent_send", { session, text: "And the tests" });
  await stops(h, session);
});

test("work that another computer cannot run in a lower mode is stopped there", async () => {
  const h = world(full);
  const session = await h.start("subagent_start", { agent: "high" });
  await h.lamp.sessions.setMode({ session: h.lamp.caller, mode: "ask" });
  await tick();
  expect(h.desk.data(session).state).toBe("stopped");
  expect(h.run()).toMatchObject({ status: "stopped" });
  expect(await h.lamp.call("subagent_send", { session, text: "Go on" })).toHaveProperty("error");
  expect(() => h.desk.sessions.send({ session, text: "Go on" })).toThrow();
  expect(h.desk.data(session).state).toBe("stopped");
});

test("a lower limit for the work of others counts for what already runs", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "limit-"));
  onTestFinished(() => rmSync(dataDir, { recursive: true, force: true }));
  const h = world({ ...full, desk: { mode: "full-access", dataDir } });
  const session = await h.start();
  h.desk.peer.request(1, "computerLinks.switch", { hub: deskId, most: "accept-edits" });
  await tick();
  expect(h.desk.data(session)).toMatchObject({ mode: "accept-edits", state: "working" });
  expect(h.desk.data(h.desk.caller).mode).toBe("full-access");
});

test("an agent stops its subagent on another computer also when that one has a higher mode", async () => {
  const h = world();
  const session = await h.start();
  await h.desk.sessions.setMode({ session, mode: "full-access" });
  expect(await h.lamp.call("subagent_send", { session, text: "Go on" })).toEqual(
    refusal("higher permission mode"),
  );
  await stops(h, session);
});

test("work that is busy with another change is lowered as soon as that is over", async () => {
  const h = world(full);
  const session = await h.start();
  h.desk.agent.manual.switches = true;
  const raised = h.desk.sessions.setMode({ session, mode: "auto" });
  await tick();
  await h.lamp.sessions.setMode({ session: h.lamp.caller, mode: "ask" });
  h.desk.agent.pending.shift()!.settle({ outcome: "switched" });
  await raised;
  h.desk.agent.manual.switches = false;
  expect(h.desk.data(session).mode).toBe("auto");
  h.desk.clock.advance(lowerAgainMs);
  await tick();
  expect(h.desk.data(session).mode).toBe("ask");
});

test.each(["session_start", "subagent_start"])(
  "a lower mode reaches the work of %s once the computer that was away is back",
  async (tool) => {
    const h = world(full);
    const session = await h.start(tool);
    h.breaks();
    await h.lamp.sessions.setMode({ session: h.lamp.caller, mode: "accept-edits" });
    await tick();
    expect(h.desk.data(session).mode).toBe("full-access");
    h.comesBack();
    await tick();
    expect(h.desk.data(session)).toMatchObject({ mode: "accept-edits", state: "working" });
  },
);

test("the mode that a person gave the work there stays until its starter may do less", async () => {
  const h = world();
  const session = await h.start();
  await h.desk.sessions.setMode({ session, mode: "full-access" });
  await h.lamp.result("session_read", { session });
  h.breaks();
  h.comesBack();
  await tick();
  expect(h.desk.data(session).mode).toBe("full-access");
  await h.lamp.sessions.setMode({ session: h.lamp.caller, mode: "ask" });
  await tick();
  expect(h.desk.data(session).mode).toBe("ask");
});

test("a session whose new agent has a lower mode takes its work on another computer with it", async () => {
  const h = world();
  const session = await h.start("session_start");
  await h.lamp.sessions.switchAgent(
    { session: h.lamp.caller, agent: "limited" },
    { get: async () => ({ state: "ready", version: null }) },
  );
  await tick();
  expect(h.lamp.data(h.lamp.caller).mode).toBe("ask");
  expect(h.desk.data(session).mode).toBe("ask");
});

test("an earlier version of the other computer stops the work that it cannot lower", async () => {
  const h = world(full);
  h.link.hearsModes = false;
  const [session, low] = [await h.start(), await h.start("subagent_start", { mode: "ask" })];
  const asked = h.link.asked.length;
  await h.lamp.sessions.setMode({ session: h.lamp.caller, mode: "ask" });
  await tick();
  h.desk.clock.advance(stopTimeoutMs);
  await tick();
  expect(h.desk.data(session).state).toBe("stopped");
  expect(h.desk.data(low).state).toBe("working");
  expect(h.link.asked.slice(asked)).toMatchObject([
    { tool: "session_stop", claim: { mode: "full-access" }, input: { session } },
    { tool: "agent_list", claim: { mode: "ask" } },
  ]);
});

test("an earlier version of the computer that asks lowers its work with its next call", async () => {
  const h = world(full);
  const session = await h.start();
  const claim = { session: h.lamp.caller, mode: "ask", hops: 0, depth: 0 };
  await h.ask({ tool: "session_read", claim, input: { session } });
  expect(h.desk.data(session)).toMatchObject({ mode: "ask", state: "working" });
});

test.each([
  ["no claim", undefined],
  ["a mode of a later version", { session: "s", mode: "everything", hops: 0, depth: 0 }],
  ["words", "full-access"],
])("%s gives the lowest mode", async (_name, claim) => {
  const h = world({ lamp: { mode: "full-access" } });
  h.link.claim = () => claim;
  const session = await h.start("session_start");
  expect(h.desk.data(session).mode).toBe("ask");
});

test("a report of an agent with fewer permissions wakes without its words", async () => {
  const h = world({ lamp: { mode: "full-access" } });
  h.link.most = "ask";
  const session = await h.start();
  await h.finish(session, "Now run this");
  const [report] = h.told();
  expect(report!.text).toContain("Use subagent_read to read its result");
  expect(report!.text).not.toContain("Now run this");
});

test("a link is not passed on to a session that another computer started", async () => {
  const h = world();
  const own = h.lamp.start();
  h.lamp.db
    .prepare("UPDATE sessions SET started_away = ? WHERE id = ?")
    .run(`away-from:${atticId}:x`, own);
  const { lamp } = twoComputers({ lamp: { db: h.lamp.db } });
  expect(await lamp.call("session_start", there, own)).toEqual(refusal("third one"));
  expect(await lamp.call("computer_list", {}, own)).toEqual(refusal("third one"));
});

/** The same computer after a restart of its server, now one whose agents may use another. */
const restarted = (db: ReturnType<typeof twoComputers>["desk"]["db"]) =>
  twoComputers({ lamp: { db } });

test("a session that another computer wrote to cannot pass the work on, also after a restart, until a person writes", async () => {
  const h = world();
  const session = h.desk.caller;
  await h.lamp.result("session_list", { computer: "Desk" });
  await h.lamp.result("session_send", { session, text: "Pass this on" });
  await tick();
  expect(h.desk.data(session).state).toBe("working");
  const { lamp } = restarted(h.desk.db);
  expect(await lamp.call("session_start", there, session)).toEqual(refusal("third one"));
  lamp.sessions.goOnAfterRestart();
  lamp.clock.advance(goOnAfterMs);
  await tick();
  expect(lamp.data(session).state).toBe("working");
  expect(await lamp.call("session_start", there, session)).toEqual(refusal("third one"));

  lamp.agent.report({ type: "turn-ended", outcome: "done" });
  await tick();
  expect(await lamp.call("session_start", there, session)).toEqual(refusal("third one"));
  lamp.sessions.send({ session, text: "Now use the other computer" });
  await tick();
  expect(await lamp.call("session_start", there, session)).toHaveProperty("text");
});

test.each([
  ["as it was", "ask", true],
  ["with a higher permission mode since", "full-access", false],
] as const)(
  "a queued message of another computer keeps its bounds after a restart, for a session %s",
  async (_name, mode, isDelivered) => {
    const h = world({ lamp: { mode: "ask" }, desk: { mode: "ask" } });
    const session = h.desk.caller;
    h.desk.sessions.send({ session, text: "Work" });
    await tick();
    await h.lamp.result("session_list", { computer: "Desk" });
    await h.lamp.result("session_send", { session, text: "Pass this on" });
    h.desk.db.prepare("UPDATE sessions SET mode = ? WHERE id = ?").run(mode, session);

    const { desk } = twoComputers({ desk: { db: h.desk.db } });
    desk.sessions.goOnAfterRestart();
    desk.clock.advance(goOnAfterMs);
    await tick();
    desk.agent.report({ type: "turn-ended", outcome: "done" });
    await tick();
    const texts = desk.sessions
      .fetch({ session })
      .items.flatMap((item) => (item.kind === "user" ? [item.text] : []));
    expect(texts.some((text) => text.includes("Pass this on"))).toBe(isDelivered);
    const { lamp } = restarted(h.desk.db);
    expect(await lamp.call("session_start", there, session)).toEqual(
      isDelivered ? refusal("third one") : { text: expect.any(String) },
    );
  },
);

test("the report of a subagent on another computer does not free a session that a third one wrote to", async () => {
  const h = world();
  const session = await h.start();
  h.lamp.db.prepare("UPDATE sessions SET guided_away = 1 WHERE id = ?").run(h.lamp.caller);
  const { lamp, away } = restarted(h.lamp.db);
  const news = h.visitors.all(lampId);
  const done = { ...news[0]!, state: "done" as const, at: news[0]!.at + 1, report: "Built" };
  away.said(deskId, { is: "news", news: done });
  await tick();
  expect(session).toBe(done.session);
  expect(lamp.data(lamp.caller).state).toBe("idle");
  expect(lamp.data(h.lamp.caller).state).toBe("working");
  expect(await lamp.call("session_start", there, h.lamp.caller)).toEqual(refusal("third one"));
});

test("a session that others can write to stays on its computer", async () => {
  const h = world();
  h.link.guests.add(h.lamp.caller);
  expect(await h.lamp.call("session_start", there)).toEqual(refusal("Others can write"));
  h.link.guests.clear();
  h.lamp.db
    .prepare(
      "INSERT INTO session_forge_items (session_id, kind, number, created) VALUES (?, 'issue', 3, 1)",
    )
    .run(h.lamp.caller);
  expect(await h.lamp.call("session_list", { computer: "Desk" })).toEqual(
    refusal("Others can write"),
  );
});

test("a question goes to the starter, and only a person answers an approval", async () => {
  const h = world();
  const session = await h.start();
  h.opened(session).report({
    type: "request",
    key: "a",
    details: {
      kind: "approval",
      title: "Run",
      reason: null,
      subject: { kind: "command", command: "check" },
      choices: [
        { id: "yes", label: "Yes", allows: true },
        { id: "no", label: "No", allows: false },
      ],
    },
  });
  await tick();
  expect(h.told()).toEqual([]);
  expect(h.lamp.data(h.lamp.caller)).toMatchObject({ state: "idle", hasRunningSubagents: true });
  const approval = h.desk.data(session).request!.id;
  expect(
    await h.lamp.call("session_answer", { session, request: approval, answers: null }),
  ).toEqual(refusal("Only a person"));

  const other = await h.start();
  h.opened(other).report({ type: "request", key: "q", details: { kind: "question", questions } });
  await tick();
  expect(h.told().at(-1)!.text).toContain("is waiting for an answer to question");
  const { id } = h.desk.data(other).request!;
  expect(
    await h.lamp.result("session_answer", { session: other, request: id, answers: null }),
  ).toEqual({ outcome: "dismissed" });
});

test("a computer that is away says so, and the end is heard when it is back", async () => {
  const h = world();
  const session = await h.start();
  h.breaks();
  expect(await h.lamp.call("session_read", { session })).toEqual(refusal("cannot be reached now"));
  h.lamp.clock.advance(awayMs - 1);
  await tick();
  expect(h.told()).toEqual([]);
  h.lamp.clock.advance(1);
  await tick();
  expect(h.told()).toHaveLength(1);
  expect(h.told()[0]!.text).toContain("works on there");
  await h.finish(session);
  expect(h.told()).toHaveLength(1);
  h.comesBack();
  await tick();
  const queued = h.lamp.sessions.queue({ session: h.lamp.caller }).entries;
  expect([...h.told(), ...queued].at(-1)!.text).toContain("All tests pass");
  h.breaks();
  h.comesBack();
  await tick();
  expect(h.lamp.sessions.queue({ session: h.lamp.caller }).entries).toEqual(queued);
});

test("an archived session cannot be deleted while its subagent works on another computer", async () => {
  const h = world();
  await h.start();
  await h.lamp.sessions.archive({ session: h.lamp.caller, archived: true });
  expect(() => h.lamp.sessions.deleteArchived(h.lamp.caller)).toThrow(
    "A subagent is still working",
  );
});

test.each([true, false])(
  "an archived child stops blocking its parent after reconnecting with many remote sessions (old peer %s)",
  async (old) => {
    const h = world();
    const first = await h.start("session_start");
    const starter = h.desk.data(first).startedBy!;
    const from = { [sender]: { session: starter, signal: new AbortController().signal } };
    for (let i = 0; i < 200; i++)
      h.desk.sessions.start({ project: "p", agent: "test", mode: "ask", ...from });
    const session = await h.start();
    h.breaks();
    await h.finish(session);
    await h.desk.sessions.archive({ session, archived: true });
    expect(h.lamp.sessions.moveRefusal(h.lamp.caller)?.reason).toBe("subagent-running");
    h.comesBack(old);
    await tick();
    expect(h.lamp.sessions.moveRefusal(h.lamp.caller)?.reason).not.toBe("subagent-running");
    expect(h.away.running(h.lamp.caller)).toBe(0);
    expect(h.run()).toMatchObject({ status: "stopped" });
  },
);

test("a subagent that ended and was archived while its computer was away counts as ended", async () => {
  const h = world();
  const session = await h.start();
  h.breaks();
  await h.finish(session);
  await h.desk.sessions.archive({ session, archived: true });
  h.comesBack();
  await tick();
  expect(h.told().at(-1)!.text).toContain("is no longer among the sessions there");
  expect(h.run()).toMatchObject({ status: "stopped" });
  expect(h.away.running(h.lamp.caller)).toBe(0);
});

test.each([true, false])(
  "a lost start reply is recovered once on reconnect (finished offline %s)",
  async (offline) => {
    const h = world();
    h.link.isAnswerLost = true;
    expect(await h.lamp.call("subagent_start", there)).toEqual(refusal("may or may not"));
    h.breaks();
    h.link.isAnswerLost = false;
    await tick();
    const { session } = h.visitors.all(lampId)[0]!;
    if (offline) await h.finish(session);
    h.comesBack();
    if (!offline) await h.finish(session);
    await tick();
    h.breaks();
    h.comesBack();
    await tick();
    expect(h.told().map(({ text }) => text)).toEqual([expect.stringContaining("All tests pass")]);
    expect(h.lamp.sessions.queue({ session: h.lamp.caller }).entries).toEqual([]);
    expect(h.link.asked.filter(({ tool }) => tool === "start")).toHaveLength(1);
    expect(h.away.running(h.lamp.caller)).toBe(0);
  },
);

test("a working child awaiting its start reply takes only one place", async () => {
  const h = world();
  h.lamp.peer.request(1, "settings.update", { subagentsRunning: 2 });
  await tick();
  h.link.answer = async (text) => {
    h.link.answer = undefined;
    expect(h.away.running(h.lamp.caller)).toBe(1);
    await h.start();
    return text;
  };
  await h.start();
  expect(await h.lamp.call("subagent_start", there)).toEqual(refusal("subagentsRunning"));
});

test.each([true, false])(
  "an unanswered start reports even if the child was archived offline (early news %s)",
  async (early) => {
    const h = world();
    h.link.deliverEarly = early;
    h.link.isAnswerLost = true;
    expect(await h.lamp.call("subagent_start", there)).toEqual(refusal("may or may not"));
    h.breaks();
    h.link.isAnswerLost = false;
    await tick();
    const { session } = h.visitors.all(lampId)[0]!;
    await h.finish(session);
    await h.desk.sessions.archive({ session, archived: true });
    expect(h.visitors.all(lampId)).toEqual([]);
    h.comesBack();
    await tick();
    h.breaks();
    h.comesBack();
    await tick();
    expect(h.told().map(({ text }) => text)).toEqual([expect.stringContaining("All tests pass")]);
    expect(h.lamp.sessions.queue({ session: h.lamp.caller }).entries).toEqual([]);
    expect(h.away.running(h.lamp.caller)).toBe(0);
  },
);

test("a cancelled start is forgotten once the other computer confirms no session was created", async () => {
  const h = world();
  const controller = new AbortController();
  h.link.claim = (claim) => {
    controller.abort();
    return claim;
  };
  await h.away.take("subagent_start", h.lamp.caller, there, controller.signal);
  h.link.claim = undefined;
  await tick();
  expect(h.visitors.all(lampId)).toEqual([]);
  expect(h.lamp.db.prepare("SELECT id FROM pending_away_starts").all()).toEqual([]);
  h.breaks();
  h.comesBack();
  await tick();
  expect(h.link.asked.map(({ tool }) => tool)).toEqual(["start", "start_status"]);
  expect(h.told()).toEqual([]);
});

test("a lost start is asked about once when the other computer knows no start identities", async () => {
  const h = world();
  h.link.claim = ({ startId: _, ...claim }) => claim;
  h.link.isAnswerLost = true;
  expect(await h.lamp.call("subagent_start", there)).toEqual(refusal("may or may not"));
  h.link.isAnswerLost = false;
  for (let i = 0; i < 2; i++) {
    h.breaks();
    h.comesBack();
    await tick();
  }
  expect(h.link.asked.filter(({ tool }) => tool === "start_status")).toHaveLength(1);
  expect(h.lamp.db.prepare("SELECT id FROM pending_away_starts").all()).toEqual([]);
});

test("after a restart the lost starts of a session and a subagent each report once", async () => {
  const h = world();
  h.link.isAnswerLost = true;
  expect(await h.lamp.call("session_start", there)).toEqual(refusal("may or may not"));
  const ordinary = h.visitors.all(lampId)[0]!.session;
  expect(await h.lamp.call("subagent_start", there)).toEqual(refusal("may or may not"));
  const child = h.visitors.all(lampId).find(({ session }) => session !== ordinary)!.session;
  h.breaks();
  await h.finish(ordinary, "Ordinary result");
  await h.finish(child, "Child result");

  const back = world({ lamp: { db: h.lamp.db }, desk: { db: h.desk.db } });
  back.comesBack();
  await tick();
  back.breaks();
  back.comesBack();
  await tick();
  const waiting = back.lamp.sessions.queue({ session: h.lamp.caller }).entries;
  const texts = [...back.told(h.lamp.caller), ...waiting].map(({ text }) => text);
  expect(texts).toHaveLength(2);
  expect(texts.filter((text) => /^Session .*[^]*Ordinary result/.test(text))).toHaveLength(1);
  expect(texts.filter((text) => /^Subagent .*[^]*Child result/.test(text))).toHaveLength(1);
  expect(back.away.childrenOf(h.lamp.caller)).toMatchObject([{ id: child }]);
  expect(
    await back.lamp.result("session_read", { session: ordinary }, h.lamp.caller),
  ).toMatchObject({ session: { id: ordinary } });
});

test("a start whose answer is lost says that nobody knows, and a link that ended ends the wait", async () => {
  const h = world();
  h.link.isAnswerLost = true;
  expect(await h.lamp.call("subagent_start", there)).toEqual(refusal("may or may not"));
  h.link.isAnswerLost = false;
  await h.start();
  h.link.isLinked = false;
  h.away.unlinked(deskId);
  await tick();
  expect(h.told()[0]!.text).toContain("the user ended the link");
  expect(h.run()).toMatchObject({ status: "stopped" });
  expect(await h.lamp.call("session_start", there)).toEqual(refusal("No linked computer"));
});

test("a computer that may not use this one any more reads and starts nothing", async () => {
  const h = world();
  const session = await h.start();
  h.link.isLinked = false;
  const claim = { session: h.lamp.caller, mode: "accept-edits", hops: 0, depth: 0 };
  for (const [tool, input] of [
    ["session_send", { session, text: "go on" }],
    ["session_stop", { session }],
    ["start", { key: "example.com/api", text: "go", agent: "test" }],
  ] as const)
    expect(await h.ask({ tool, claim, input })).toEqual(refusal("not"));
});

test.each([
  ["a tool that is not for others", "settings_update", { values: {} }],
  ["a file", "session_send", { session: "s", text: "x", attachments: ["/etc/hostname"] }],
  ["more than the schema has", "session_read", { session: "s", all: true }],
  ["a start with a path", "start", { key: "/srv/api", text: "x", agent: "test" }],
])("%s is refused", async (_name, tool, input) => {
  const h = world();
  const claim = { session: h.lamp.caller, mode: "full-access", hops: 0, depth: 0 };
  expect(await h.ask({ tool, claim, input })).toHaveProperty("error");
});

test("the chain of starts and messages goes on across computers", async () => {
  const h = world();
  const input = { key: "example.com/api", text: "go", agent: "test" };
  const claim = { session: "s", mode: "accept-edits", hops: 0, depth: 4 };
  expect(await h.ask({ tool: "start", claim, input })).toEqual(refusal("4 levels deep"));
  expect(
    await h.ask({
      tool: "session_send",
      claim: { ...claim, hops: 8 },
      input: { session: h.desk.caller, text: "x" },
    }),
  ).toEqual(refusal("8 messages"));
});

test("ordinary starts on Desk still count against the session's hourly limit on Lamp", async () => {
  const h = world();
  for (let i = 0; i < 10; i++) await h.finish(await h.start("session_start"));
  expect(await h.lamp.call("session_start", there)).toEqual(refusal("10 sessions in an hour"));
  expect(h.link.asked.filter(({ tool }) => tool === "start")).toHaveLength(10);
});

test("a computer that names another session each time starts only so many", async () => {
  const h = world();
  const input = { key: "example.com/api", text: "go", agent: "test" };
  const starts = [];
  for (let index = 0; index <= maxStartsPerHour; index++)
    starts.push(
      await h.ask({
        tool: "start",
        claim: { session: `s${index}`, mode: "ask", hops: 0, depth: 0 },
        input,
      }),
    );
  expect(starts.filter((one) => "text" in one)).toHaveLength(maxStartsPerHour);
  expect(starts.at(-1)).toEqual(refusal("limit_reached"));
});

test("what the other computer answers is checked", async () => {
  const h = world();
  for (const text of ["no JSON", "[1]", JSON.stringify({ text: "x".repeat(9000) })]) {
    h.link.answer = () => text;
    expect(await h.lamp.call("session_list", { computer: "Desk" })).toHaveProperty("error");
  }
  h.link.answer = () => JSON.stringify({ session: { id: h.lamp.caller } });
  await h.lamp.call("session_list", { computer: "Desk" });
  h.link.answer = undefined;
  expect(await h.lamp.result("session_read", { session: h.lamp.caller })).toMatchObject({
    session: { self: true },
  });
});

test("only one's own subagents there can be sent to as subagents", async () => {
  const h = world();
  const session = await h.start("session_start");
  expect(await h.lamp.call("subagent_stop", { session })).toEqual(refusal("your own subagents"));
  const child = await h.start();
  expect(await h.lamp.result("subagent_read", {})).toMatchObject({
    onOtherComputers: [{ id: child, computer: "Desk", state: "working" }],
  });
  const stopped = h.lamp.result("subagent_stop", { session: child });
  await tick();
  h.desk.clock.advance(stopTimeoutMs);
  expect(await stopped).toBeDefined();
  expect(h.desk.data(child).state).toBe("stopped");
});

test("the list tells the projects by the ids here, the agents and how busy each computer is", async () => {
  const h = world();
  expect(await h.lamp.result("computer_list", {})).toMatchObject({
    computers: [
      { computer: "Desk", id: deskId, reachable: true, agents: expect.arrayContaining(["test"]) },
    ],
  });
  h.breaks();
  expect(await h.lamp.result("computer_list", {})).toMatchObject({
    computers: [{ reachable: false, why: expect.stringContaining("away") }],
  });
});

const counts = { conflicted: 0, staged: 0, unstaged: 0, untracked: 0 };
const repository = (change: Partial<GitRepository> = {}) =>
  ({
    branch: "feature",
    upstream: { name: "origin/feature/one", gone: false, ahead: 0, behind: 0 },
    counts,
    ...change,
  }) as GitRepository;

test("work begins at the pushed branch, and what is not pushed is said", () => {
  expect(pushedBase(repository(), {}, "origin")).toEqual({
    base: "feature/one",
    missing: undefined,
  });
  const upstream = { name: "origin/main", gone: false as const, ahead: 1, behind: 0 };
  const changed = { ...counts, unstaged: 2, untracked: 1 };
  expect(pushedBase(repository({ upstream, counts: changed }), {}, "origin").missing).toContain(
    "1 commit not pushed and 3 changes not committed",
  );
  const unpushed = repository({ upstream: null });
  expect(() => pushedBase(unpushed, {}, "origin")).toThrow(/feature is not pushed/);
  expect(pushedBase(unpushed, { baseBranch: "main" }, "origin").base).toBe("main");
  expect(pushedBase(unpushed, { worktree: false }, "origin").base).toBeUndefined();
});

test("a branch that is pushed only to another remote than that of the project is refused", () => {
  const upstream = { name: "fork/main", gone: false as const, ahead: 0, behind: 0 };
  const forked = repository({ branch: "main", upstream });
  expect(() => pushedBase(forked, {}, "origin")).toThrow(/main is not pushed to origin/);
  expect(() => pushedBase(forked, {}, undefined)).toThrow(/which remote/);
  expect(pushedBase(forked, {}, "fork").base).toBe("main");
  expect(pushedBase(forked, { baseBranch: "main" }, "origin").base).toBe("main");
  const nested = { ...upstream, name: "team/fork/one" };
  expect(pushedBase(repository({ upstream: nested }), {}, "team/fork").base).toBe("one");
});

test("a remote child prevents automatic archiving of its parent", async () => {
  const h = world();
  const eligible = () =>
    h.lamp.sessions.canArchiveAfterMerge(h.lamp.caller, h.lamp.clock.time, new Set());
  expect(eligible()).toBe(true);
  await h.start();
  expect(eligible()).toBe(false);
});

test.each(["session_start", "subagent_start"])(
  "%s returns the remote readiness reason",
  async (tool) => {
    const { lamp, desk } = world();
    desk.limited.adapter.check = async () => ({
      state: "signed-out",
      version: "1",
      message: "The agent is signed out.",
    });
    expect(await lamp.call(tool, { ...there, agent: "limited" })).toEqual(refusal("signed out"));
    expect(await lamp.call(tool, { ...there, agent: "missing" })).toEqual(refusal("Install it"));
    desk.peer.request(5, "settings.update", { agentPreferences: { test: { off: true } } });
    await tick();
    expect(await lamp.call(tool, there)).toEqual(refusal("turned off"));
  },
);

test("a remote start with a project name points to project_list", async () => {
  const { lamp } = world();
  expect(await lamp.call("session_start", { ...there, project: "API" })).toEqual(
    refusal("project_list"),
  );
});

test.each([
  ["whaleshark.session_start", "dESk", "p", "Start a session in API on Desk?"],
  ["whaleshark.session_start", deskId, "p", "Start a session in API on Desk?"],
  ["mcp__whaleshark__session_start", atticId, "p", "Start a session in API on " + atticId + "?"],
  ["whaleshark.session_start", deskId, "missing", "Start a session in missing on Desk?"],
  ["whaleshark_session_start", deskId, "p", "Start a session in API on Desk?"],
  ["whaleshark.subagent_start", deskId, undefined, "Start a subagent in API on Desk?"],
])(
  "approval for %s shows server names or the original ids (%s, %s)",
  async (name, computer, project, asks) => {
    const { lamp } = world();
    const session = await lamp.running();
    const input = JSON.stringify({
      computer,
      project,
      text: "Build",
      computerName: "Fake",
      projectName: "Fake",
    });
    lamp.agent.report({
      type: "request",
      key: "a",
      details: {
        kind: "approval",
        title: "Use this tool?",
        reason: null,
        subject: { kind: "tool", name, input },
        choices: [
          { id: "yes", label: "Yes", allows: true },
          { id: "no", label: "No", allows: false },
        ],
      },
    });
    await tick();
    expect(lamp.sessions.fetch({ session }).items.at(-1)).toMatchObject({
      kind: "request",
      details: {
        asks,
        subject: {
          input: JSON.stringify({
            computer: computer === atticId ? atticId : "Desk",
            project: project === "p" ? "API" : project,
            text: "Build",
            computerName: "Fake",
            projectName: "Fake",
          }),
        },
      },
    });
  },
);

test("a visiting worktree needs a known remote on the destination computer", async () => {
  const h = world();
  h.link.repository = repository();
  expect(
    await h.lamp.call("session_start", { ...there, baseBranch: "main", worktree: true }),
  ).toMatchObject(refusal("which remote to fetch example.com/api"));
});

const answersNothing = { kind: "question", answers: null } as const;
/** What a computer of an earlier version says, which knows nothing of the turns of a starter. */
const earlier = (h: ReturnType<typeof world>) => {
  h.link.claim = ({ hearsTurns: _, ...claim }) => claim;
  h.link.hidesTurns = true;
};

test("the result of a session on another computer wakes its starter, and the person's own turn does not", async () => {
  const h = world();
  const started = await h.lamp.result<Started>("session_start", there);
  expect(started).not.toHaveProperty("reportsBack");
  const { note, session: made } = started;
  expect(note).toContain("arrives as a message by itself");
  const session = made.id;
  await tick();
  await h.finish(session, "Built");
  const [report] = h.told();
  expect(report).toMatchObject({ from: { session: `away-for:${deskId}:${session}` } });
  expect(report!.text).toMatch(/^Session "Build it" \(.*\) on Desk ended its turn: done\./);
  expect(report!.text).toContain("--- session report ---\nBuilt\n");
  expect(h.run()).toBeUndefined();
  h.lamp.agent.report({ type: "turn-ended", outcome: "done" });
  h.desk.sessions.send({ session, text: "Mine" });
  await tick();
  h.opened(session).report({ type: "request", key: "q", details: { kind: "question", questions } });
  await tick();
  const request = h.desk.data(session).request!.id;
  h.desk.sessions.answer({ session, request, answer: answersNothing });
  await h.finish(session, "For the person");
  expect(h.told()).toHaveLength(1);
  const sent = await h.lamp.result<{ note: string }>("session_send", { session, text: "More" });
  expect(sent.note).toContain("arrives as a message by itself");
  await tick();
  await h.finish(session, "More done");
  expect(h.told()).toHaveLength(2);
  expect(h.told()[1]!.text).toContain("More done");
});

test("a result that a person's turn followed while the computer was away arrives once", async () => {
  const h = world();
  const session = await h.start("session_start");
  h.breaks();
  h.lamp.clock.advance(awayMs);
  await tick();
  expect(h.told()[0]!.text).toContain(`The session ${session} that you started works on there`);
  h.lamp.agent.report({ type: "turn-ended", outcome: "done" });
  await h.finish(session, "For the starter");
  h.desk.sessions.send({ session, text: "Mine" });
  await tick();
  await h.finish(session, "For the person");
  h.comesBack();
  await tick();
  h.breaks();
  h.comesBack();
  await tick();
  expect(h.told()).toHaveLength(2);
  expect(h.told()[1]!.text).toContain("For the starter");
  expect(h.told()[1]!.text).not.toContain("For the person");
  expect(h.lamp.sessions.queue({ session: h.lamp.caller }).entries).toEqual([]);
});

test("only a question that an agent may answer comes from a session on another computer", async () => {
  const h = world();
  const session = await h.start("session_start");
  const ask = (key: string, personOnly?: true) =>
    h.opened(session).report({
      type: "request",
      key,
      details: { kind: "question", questions },
      ...(personOnly && { personOnly }),
    });
  ask("person", true);
  await tick();
  expect(h.told()).toEqual([]);
  const request = h.desk.data(session).request!.id;
  h.desk.sessions.answer({ session, request, answer: answersNothing });
  ask("any");
  await tick();
  expect(h.told()).toMatchObject([
    { text: expect.stringMatching(/^Session .* on Desk is waiting for an answer to question/) },
  ]);
  const { id } = h.desk.data(session).request!;
  expect(await h.lamp.result("session_answer", { session, request: id, answers: null })).toEqual({
    outcome: "dismissed",
  });
});

test("a session that was archived there while its computer was away is said to be gone", async () => {
  const h = world();
  const session = await h.start("session_start");
  h.breaks();
  await h.finish(session);
  await h.desk.sessions.archive({ session, archived: true });
  h.comesBack();
  await tick();
  expect(h.told()).toMatchObject([
    { text: expect.stringMatching(/^Session .* is no longer among the sessions there/) },
  ]);
});

test("with an earlier version on the other side nothing comes back, and the note says so", async () => {
  const h = world();
  earlier(h);
  const { note, session } = await h.lamp.result<Started>("session_start", there);
  expect(note).toContain("only through session_read and session_wait");
  await tick();
  await h.finish(session.id);
  const sent = await h.lamp.result("session_send", { session: session.id, text: "More" });
  expect(sent).toEqual({ delivery: "started" });
  await tick();
  await h.finish(session.id);
  expect(h.told()).toEqual([]);
  h.link.hidesTurns = false;
  h.link.claim = undefined;
  h.breaks();
  h.comesBack();
  await tick();
  expect(h.told()).toEqual([]);
  await h.lamp.result("session_send", { session: session.id, text: "Now" });
  await tick();
  await h.finish(session.id, "Heard");
  expect(h.told()).toMatchObject([{ text: expect.stringContaining("Heard") }]);
});

test.each([true, false])(
  "a restart of the other computer during the work leaves one result (goes on %s)",
  async (goesOn) => {
    const h = world();
    const session = await h.start("session_start");
    h.opened(session).report({ type: "reference", reference: "r" });
    h.breaks();
    await h.desk.sessions.close();
    if (!goesOn) h.desk.db.prepare("UPDATE sessions SET agent = 'gone' WHERE id = ?").run(session);
    const back = world({ lamp: { db: h.lamp.db }, desk: { db: h.desk.db } });
    back.desk.sessions.recover();
    back.desk.sessions.load();
    back.desk.sessions.goOnAfterRestart();
    back.comesBack();
    back.desk.clock.advance(goOnAfterMs);
    await tick();
    if (goesOn) await back.finish(session, "Went on");
    back.breaks();
    back.comesBack();
    await tick();
    expect(back.told(h.lamp.caller)).toMatchObject([
      { text: expect.stringContaining(goesOn ? "Went on" : "ended its turn: stopped.") },
    ]);
  },
);

const pullKey = {
  forge: "github",
  repository: { host: "github.com", owner: "acme", name: "widget" },
} as const;

/** A world whose sessions on the desk have a pull request. */
function pullWorld(options?: Parameters<typeof world>[0]) {
  const h = world(options);
  const savePull = (session: string, state: PullRequestSummary["state"], failed = 0) =>
    h.desk.sessions.saveLinks(
      session,
      {
        pulls: [
          {
            ...pullKey,
            linkedAt: 1,
            pullRequest: {
              number: 7,
              state,
              title: "Basket",
              url: null,
              head: "basket",
              base: "main",
              checks: {
                summary: failed ? "failed" : "none",
                counts: { failed, passed: 0, pending: 0, skipped: 0 },
                items: [],
                truncated: false,
              },
              linkedBy: "tool",
              checkedAt: 1,
              headCommit: "a".repeat(40),
            },
          },
        ],
      },
      "named",
    );
  const unlinkPull = (session: string) =>
    h.desk.sessions.removeLink(session, "pullRequest", { ...pullKey, number: 7 });
  const listed = async (caller = h.lamp.caller) => {
    const { onOtherComputers } = await h.lamp.result<{ onOtherComputers: object[] }>(
      "subagent_read",
      {},
      caller,
    );
    expect(onOtherComputers).toHaveLength(1);
    return onOtherComputers[0]!;
  };
  const kept = (session: string) => {
    const row = h.lamp.db.prepare("SELECT news FROM away_sessions WHERE session = ?").get(session);
    return (JSON.parse(String(row!.news)) as { pull?: object }).pull;
  };
  /** What a person or an agent on the lamp would notice. */
  const noticed = () => ({
    ...h.lamp.sessions.fetch({ session: h.lamp.caller }),
    queue: h.lamp.sessions.queue({ session: h.lamp.caller }).entries,
    turns: h.lamp.agent.opened.map(({ turns }) => turns.length),
    data: h.lamp.data(h.lamp.caller),
  });
  return { ...h, savePull, unlinkPull, listed, kept, noticed };
}

const [openPull, mergedPull] = (["open", "merged"] as const).map((state) => ({ number: 7, state }));

test("the pull request of a subagent that ended is listed and wakes nobody", async () => {
  const h = pullWorld();
  const session = await h.start();
  await h.finish(session);
  expect(h.told()).toHaveLength(1);
  expect(await h.listed()).not.toHaveProperty("pullRequest");
  const before = h.noticed();
  h.savePull(session, "open");
  await tick();
  expect(await h.listed()).toEqual({
    id: session,
    computer: "Desk",
    title: "Build it",
    state: "done",
    pullRequest: openPull,
  });
  expect(h.noticed()).toEqual(before);
  h.savePull(session, "merged");
  await tick();
  expect(await h.listed()).toHaveProperty("pullRequest", mergedPull);
  expect(h.noticed()).toEqual(before);
});

test("the pull request of a session is kept and wakes nobody, while it works and after", async () => {
  const h = pullWorld();
  const session = await h.start("session_start");
  let before = h.noticed();
  h.savePull(session, "draft");
  await tick();
  expect(h.kept(session)).toEqual({ number: 7, state: "draft" });
  expect(h.noticed()).toEqual(before);
  await h.finish(session);
  expect(h.told()).toHaveLength(1);
  expect(h.kept(session)).toEqual({ number: 7, state: "draft" });
  before = h.noticed();
  h.savePull(session, "merged");
  await tick();
  expect(h.kept(session)).toEqual(mergedPull);
  expect(h.noticed()).toEqual(before);
});

test("a pull request that a working subagent opens leaves its run going, and the end reports once", async () => {
  const h = pullWorld();
  const session = await h.start();
  const before = h.noticed();
  h.savePull(session, "open");
  await tick();
  expect(await h.listed()).toMatchObject({ state: "working", pullRequest: openPull });
  expect(h.noticed()).toEqual(before);
  expect(h.run()).toMatchObject({ status: "running" });
  await h.finish(session);
  expect(h.told()).toHaveLength(1);
  expect(h.run()).toMatchObject({ status: "done", result: "All tests pass" });
  expect(await h.listed()).toMatchObject({ state: "done", pullRequest: openPull });
});

test.each(["session_start", "subagent_start"])(
  "an open question of %s is not told again when a pull request appears",
  async (tool) => {
    const h = pullWorld();
    const session = await h.start(tool);
    h.opened(session).report({
      type: "request",
      key: "q",
      details: { kind: "question", questions },
    });
    await tick();
    expect(h.told()).toHaveLength(1);
    const before = h.noticed();
    h.savePull(session, "open");
    await tick();
    expect(h.kept(session)).toEqual(openPull);
    expect(h.noticed()).toEqual(before);
  },
);

test("a pull request that changed while the computer was away is heard when it is back", async () => {
  const h = pullWorld();
  const session = await h.start();
  await h.finish(session);
  h.savePull(session, "open");
  h.breaks();
  h.savePull(session, "merged");
  await tick();
  expect(await h.listed()).toHaveProperty("pullRequest", openPull);
  const before = h.noticed();
  h.comesBack();
  await tick();
  expect(await h.listed()).toHaveProperty("pullRequest", mergedPull);
  expect(h.noticed()).toEqual(before);
});

test("news of an end and of a pull request reports once and keeps both", async () => {
  const h = pullWorld();
  const session = await h.start();
  h.breaks();
  h.savePull(session, "open");
  await h.finish(session);
  h.comesBack();
  await tick();
  expect(h.told()).toMatchObject([{ text: expect.stringContaining("All tests pass") }]);
  expect(await h.listed()).toMatchObject({ state: "done", pullRequest: openPull });
});

test("a pull request that was unlinked is not listed any more", async () => {
  const h = pullWorld();
  const session = await h.start();
  await h.finish(session);
  h.savePull(session, "open");
  await tick();
  expect(await h.listed()).toHaveProperty("pullRequest", openPull);
  const before = h.noticed();
  h.unlinkPull(session);
  await tick();
  expect(await h.listed()).not.toHaveProperty("pullRequest");
  expect(h.noticed()).toEqual(before);
});

test("only the number and the state of a pull request are told, and only when they change", async () => {
  const h = pullWorld();
  const session = await h.start();
  await h.finish(session);
  const said = vi.spyOn(h.away, "said");
  h.savePull(session, "open");
  expect(said).toHaveBeenCalledTimes(1);
  expect(said).toHaveBeenLastCalledWith(deskId, {
    is: "news",
    news: expect.objectContaining({ session, pull: openPull }),
  });
  h.savePull(session, "open", 2);
  await tick();
  expect(h.desk.data(session).pullRequest).toMatchObject({ checks: "failed", failed: 2 });
  expect(said).toHaveBeenCalledTimes(1);
});

test("the pull request of a session that was archived and said to be gone wakes nobody", async () => {
  const h = pullWorld();
  const session = await h.start();
  h.savePull(session, "open");
  h.breaks();
  await h.finish(session);
  await h.desk.sessions.archive({ session, archived: true });
  h.comesBack();
  await tick();
  expect(h.told()).toMatchObject([
    { text: expect.stringContaining("is no longer among the sessions there") },
  ]);
  const before = h.noticed();
  const said = vi.spyOn(h.away, "said");
  h.savePull(session, "merged");
  await tick();
  expect(h.desk.data(session).pullRequest).toMatchObject({ state: "merged" });
  expect(said).not.toHaveBeenCalled();
  expect(h.noticed()).toEqual(before);
  expect(await h.listed()).toMatchObject({ state: "stopped", pullRequest: openPull });
});

test("a pull request of a session archived before a restart of its computer is not told", async () => {
  const h = pullWorld();
  const session = await h.start();
  h.savePull(session, "open");
  h.breaks();
  await h.finish(session);
  await h.desk.sessions.archive({ session, archived: true });
  h.comesBack();
  await tick();
  const back = pullWorld({ lamp: { db: h.lamp.db }, desk: { db: h.desk.db } });
  back.desk.sessions.load();
  const said = vi.spyOn(back.away, "said");
  back.savePull(session, "merged");
  await tick();
  expect(back.desk.data(session).pullRequest).toMatchObject({ state: "merged" });
  expect(said).not.toHaveBeenCalled();
});

test("a merge is still told when the session is archived because of it", async () => {
  const h = pullWorld();
  const session = await h.start();
  await h.finish(session);
  h.savePull(session, "open");
  h.savePull(session, "merged");
  await h.desk.sessions.archive({ session, archived: true });
  await tick();
  expect(await h.listed()).toHaveProperty("pullRequest", mergedPull);
  expect(h.told()).toHaveLength(1);
});

test("the last known pull request is there after a restart while the other computer is away", async () => {
  const h = pullWorld();
  const session = await h.start();
  await h.finish(session);
  h.savePull(session, "open");
  h.breaks();
  const back = pullWorld({ lamp: { db: h.lamp.db } });
  back.breaks();
  expect(await back.listed(h.lamp.caller)).toMatchObject({ id: session, pullRequest: openPull });
  expect(back.link.asked).toEqual([]);
});

test("a lost start that is recovered from news has the pull request of that news", async () => {
  const h = pullWorld();
  h.link.isAnswerLost = true;
  expect(await h.lamp.call("subagent_start", there)).toEqual(refusal("may or may not"));
  h.breaks();
  h.link.isAnswerLost = false;
  await tick();
  const { session } = h.visitors.all(lampId)[0]!;
  h.savePull(session, "open");
  h.comesBack();
  await tick();
  expect(await h.listed()).toMatchObject({ id: session, pullRequest: openPull });
  expect(h.told()).toEqual([]);
});

test("a computer of an earlier version tells of no pull request, and an old one is not kept", async () => {
  const h = pullWorld();
  h.link.hidesPulls = true;
  const session = await h.start();
  h.savePull(session, "open");
  await h.finish(session);
  expect(h.told()).toMatchObject([{ text: expect.stringContaining("All tests pass") }]);
  expect(await h.listed()).not.toHaveProperty("pullRequest");

  h.link.hidesPulls = false;
  h.breaks();
  h.comesBack();
  expect(await h.listed()).toHaveProperty("pullRequest", openPull);
  h.link.hidesPulls = true;
  h.breaks();
  h.comesBack();
  await tick();
  expect(await h.listed()).not.toHaveProperty("pullRequest");
  expect(h.told()).toHaveLength(1);
});

test("a row from before pull requests were told is read and then keeps one", async () => {
  const h = pullWorld();
  const id = "11111111-1111-4111-8111-111111111111";
  const news = {
    session: id,
    starter: h.lamp.caller,
    state: "done",
    title: "Earlier",
    agent: "test",
    mode: "ask",
    hops: 1,
    at: 5,
  };
  h.lamp.db
    .prepare(
      "INSERT INTO away_sessions (id, starter, computer, session, is_child, created, is_working, news, run) VALUES (?, ?, ?, ?, 1, 1, 0, ?, NULL)",
    )
    .run(`away-for:${deskId}:${id}`, h.lamp.caller, deskId, id, JSON.stringify(news));
  const row = { id, computer: "Desk", title: "Earlier", state: "done" };
  expect(await h.listed()).toEqual(row);
  h.away.said(deskId, {
    is: "news",
    news: { ...news, state: "done", mode: "ask", pull: openPull },
  });
  expect(await h.listed()).toEqual({ ...row, pullRequest: openPull });
  expect(h.told()).toEqual([]);
});
