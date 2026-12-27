import type { DatabaseSync } from "node:sqlite";
import type { KnownItem, SessionEntity } from "@whaleshark/protocol";
import { describe, expect, test } from "vite-plus/test";
import type { AgentAdapter } from "../adapter.ts";
import { AgentModes } from "../agent-modes.ts";
import { Directory } from "../directory.ts";
import { maxProjects, Projects } from "../projects.ts";
import { idleCloseMs, maxQueued, maxSessions, Sessions, stopTimeoutMs } from "../sessions.ts";
import { memoryDatabase } from "../test-connection.ts";
import {
  MemoryProcesses,
  TestClock,
  testAdapter,
  testAttachments,
  testPages,
} from "../test-sessions.ts";
import type { SessionTools } from "./endpoint.ts";

const projectId = "3b9e1f4a-62c8-4d0e-a7b5-8c1d2e3f4a5b";
const minute = 60_000;
const tick = () => new Promise((resolve) => setImmediate(resolve));

function setup(
  options: { db?: DatabaseSync; clock?: TestClock; takesTools?: boolean; relay?: boolean } = {},
) {
  const db = options.db ?? memoryDatabase();
  if (!options.db) {
    db.prepare("INSERT INTO projects (id, name, path, trust) VALUES (?, ?, ?, ?)").run(
      projectId,
      "api",
      "/srv/api",
      "trusted",
    );
  }
  const clock = options.clock ?? new TestClock();
  const directory = new Directory();
  const logs: string[] = [];
  const test = testAdapter("test", undefined, { relayedServers: options.relay ?? false });
  const offered: boolean[] = [];
  const adapter: AgentAdapter =
    options.takesTools === false ? test.adapter : { ...test.adapter, tools: "http" };
  const grants: { session: string; token: string; revoked: number }[] = [];
  const turnEnds: { session: string; stopped: boolean }[] = [];
  const tools: SessionTools = {
    grant: (session, context) => {
      offered.push(context !== undefined);
      const grant = { session, token: `token-${grants.length + 1}`, revoked: 0 };
      grants.push(grant);
      return {
        tools: {
          url: "http://127.0.0.1:9/mcp",
          token: grant.token,
          servers: [],
          preAllowed: ["show_message"],
        },
        revoke: () => grant.revoked++,
      };
    },
    turnEnded: (session, stopped) => turnEnds.push({ session, stopped }),
  };
  const projects = new Projects({
    db,
    directory,
    log: (line) => logs.push(line),
    limit: maxProjects,
    defaultTrust: () => "ask",
  });
  const sessions = new Sessions({
    tools,
    db,
    directory,
    adapters: [adapter],
    limit: maxSessions,
    maxQueued,
    projects,
    modes: new AgentModes([adapter], (line) => logs.push(line)),
    defaultMode: () => "full-access",
    log: (line) => logs.push(line),
    rawLog: { write: () => {} },
    environment: () => Promise.resolve({ PATH: "/usr/bin" }),
    fail: (error) => {
      throw error;
    },
    processes: new MemoryProcesses(),
    idleCloseMs,
    models: { checkChoice: async () => undefined },
    clock,
    attachments: testAttachments(db, clock),
    pages: testPages,
  });
  sessions.recover();
  projects.load();
  sessions.load();
  const data = (id: string) => (directory.get("session", id) as SessionEntity | undefined)?.data;
  const items = (id: string) => sessions.fetch({ session: id }).items as KnownItem[];
  const changes = (id: string) => directory.get("session", id)?.seq ?? 0;
  const afterTurn = async () => {
    const { id } = sessions.start({ project: projectId, agent: "test" }).session;
    sessions.send({ session: id, text: "go" });
    await tick();
    test.report({ type: "turn-ended", outcome: "done" });
    return id;
  };
  const hold = (id: string, minutes: number) =>
    sessions.setHold(id, { reason: "pnpm build", until: clock.now() + minutes * minute });
  return {
    db,
    clock,
    directory,
    sessions,
    data,
    items,
    changes,
    afterTurn,
    hold,
    grants,
    offered,
    turnEnds,
    ...test,
  };
}

describe("the session token", () => {
  test.each([true, false])(
    "the tools grant receives relay access only with the capability (%s)",
    async (relay) => {
      const { afterTurn, offered } = setup({ relay });
      await afterTurn();
      expect(offered).toEqual([relay]);
    },
  );

  test("an adapter that takes tools gets the endpoint and a token of its own when it opens", async () => {
    const { afterTurn, last, grants } = setup();
    const id = await afterTurn();
    expect(last().options.tools).toEqual({
      url: "http://127.0.0.1:9/mcp",
      token: "token-1",
      servers: [],
      preAllowed: ["show_message"],
    });
    expect(grants).toEqual([{ session: id, token: "token-1", revoked: 0 }]);
  });

  test("an adapter that takes no tools gets no token and no tools", async () => {
    const { afterTurn, last, grants } = setup({ takesTools: false });
    await afterTurn();
    expect(last().options.tools).toBeUndefined();
    expect(grants).toEqual([]);
  });

  test("is revoked once when the idle close closes the agent, and the next open makes a new one", async () => {
    const { afterTurn, clock, grants, sessions, opened } = setup();
    const id = await afterTurn();
    clock.advance(idleCloseMs);
    expect(grants.map((grant) => grant.revoked)).toEqual([1]);
    sessions.send({ session: id, text: "again" });
    await tick();
    expect(opened.map((each) => each.options.tools?.token)).toEqual(["token-1", "token-2"]);
    expect(grants.map((grant) => grant.revoked)).toEqual([1, 0]);
  });

  test("is revoked when the agent's process exits", async () => {
    const { afterTurn, grants, report } = setup();
    await afterTurn();
    report({ type: "exited", code: 1, signal: null });
    expect(grants[0]?.revoked).toBe(1);
  });

  test("is revoked when a stop closes an agent that does not end its turn", async () => {
    const { sessions, grants, clock } = setup();
    const { id } = sessions.start({ project: projectId, agent: "test" }).session;
    sessions.send({ session: id, text: "go" });
    await tick();
    const stopping = sessions.stop({ session: id });
    clock.advance(stopTimeoutMs);
    await stopping;
    expect(grants[0]?.revoked).toBe(1);
  });

  test("is revoked when the agent cannot be opened", async () => {
    const { sessions, grants, failures } = setup();
    failures.open = new Error("No agent here");
    const { id } = sessions.start({ project: projectId, agent: "test" }).session;
    sessions.send({ session: id, text: "go" });
    await tick();
    await tick();
    expect(grants).toHaveLength(1);
    expect(grants[0]?.revoked).toBe(1);
  });

  test("is revoked when the server stops", async () => {
    const { afterTurn, grants, sessions } = setup();
    await afterTurn();
    await sessions.close();
    expect(grants[0]?.revoked).toBe(1);
  });

  test("the session code is told when a turn ends, and whether it was stopped", async () => {
    const { sessions, turnEnds, clock } = setup();
    const { id } = sessions.start({ project: projectId, agent: "test" }).session;
    sessions.send({ session: id, text: "go" });
    await tick();
    const stopping = sessions.stop({ session: id });
    clock.advance(stopTimeoutMs);
    await stopping;
    expect(turnEnds).toEqual([{ session: id, stopped: true }]);
  });
});

describe("a notice", () => {
  test("is added to the timeline with or without a turn, and changes nothing else", async () => {
    const { afterTurn, sessions, items, data } = setup();
    const id = await afterTurn();
    const before = data(id);
    sessions.addNotice(id, "The **build** passed.");
    expect(items(id).at(-1)).toMatchObject({ kind: "notice", text: "The **build** passed." });
    expect(data(id)).toEqual(before);
  });
});

describe("a hold", () => {
  test("shows the session working with its reason, until its time passes; then the last turn's state", async () => {
    const { afterTurn, hold, data, changes, clock } = setup();
    const id = await afterTurn();
    expect(data(id)).toMatchObject({ state: "done", hold: null });
    const before = changes(id);
    hold(id, 2);
    expect(changes(id)).toBe(before + 1);
    expect(data(id)).toMatchObject({
      state: "working",
      hold: { reason: "pnpm build", until: clock.now() + 2 * minute },
    });
    clock.advance(2 * minute - 1);
    expect(data(id)?.state).toBe("working");
    clock.advance(1);
    expect(changes(id)).toBe(before + 2);
    expect(data(id)).toMatchObject({ state: "done", hold: null });
  });

  test("on a session with no turn yet ends as idle", async () => {
    const { sessions, data, clock } = setup();
    const { id } = sessions.start({ project: projectId, agent: "test" }).session;
    sessions.setHold(id, { reason: "x", until: clock.now() + minute });
    expect(data(id)?.state).toBe("working");
    clock.advance(minute);
    expect(data(id)?.state).toBe("idle");
  });

  test("a later hold replaces the earlier one, and ending it ends the hold", async () => {
    const { afterTurn, hold, sessions, data, clock } = setup();
    const id = await afterTurn();
    hold(id, 1);
    hold(id, 5);
    clock.advance(minute);
    expect(data(id)).toMatchObject({ state: "working", hold: { until: clock.now() + 4 * minute } });
    sessions.setHold(id, undefined);
    expect(data(id)).toMatchObject({ state: "done", hold: null });
  });

  test("a send starts a turn, and the session stays working after it until the hold ends", async () => {
    const { afterTurn, hold, sessions, data, report, last, clock } = setup();
    const id = await afterTurn();
    hold(id, 3);
    sessions.send({ session: id, text: "more" });
    await tick();
    expect(last().turns).toEqual(["go", "more"]);
    report({ type: "turn-ended", outcome: "failed", error: "Broken" });
    expect(data(id)).toMatchObject({ state: "working", hold: { reason: "pnpm build" } });
    clock.advance(3 * minute);
    expect(data(id)).toMatchObject({ state: "error", hold: null });
  });

  test("the idle close waits for the hold, and starts from when it ends", async () => {
    const { afterTurn, hold, clock, last } = setup();
    hold(await afterTurn(), 30);
    clock.advance(idleCloseMs);
    expect(last().closes).toBe(0);
    clock.advance(30 * minute - idleCloseMs);
    expect(last().closes).toBe(0);
    clock.advance(idleCloseMs - 1);
    expect(last().closes).toBe(0);
    clock.advance(1);
    expect(last().closes).toBe(1);
  });

  test("a turn that starts and ends during a hold leaves the hold in place, and the idle close does not run", async () => {
    const { afterTurn, hold, sessions, data, report, last, clock } = setup();
    const id = await afterTurn();
    hold(id, 30);
    sessions.send({ session: id, text: "more" });
    await tick();
    report({ type: "turn-ended", outcome: "done" });
    clock.advance(idleCloseMs + 1);
    expect(last().closes).toBe(0);
    expect(data(id)).toMatchObject({ state: "working", hold: { reason: "pnpm build" } });
  });

  test("a stop with no turn closes the agent, ends the hold and leaves the session stopped, with no item", async () => {
    const { afterTurn, hold, sessions, data, items, last, grants } = setup();
    const id = await afterTurn();
    hold(id, 10);
    const before = items(id);
    await sessions.stop({ session: id });
    expect(last().closes).toBe(1);
    expect(grants[0]?.revoked).toBe(1);
    expect(data(id)).toMatchObject({ state: "stopped", hold: null });
    expect(items(id)).toEqual(before);
  });

  test("a stop with a turn ends the hold and stops the turn as before", async () => {
    const { afterTurn, hold, sessions, data, report, items } = setup();
    const id = await afterTurn();
    hold(id, 10);
    sessions.send({ session: id, text: "more" });
    await tick();
    const stopping = sessions.stop({ session: id });
    expect(data(id)?.hold).toBeNull();
    report({ type: "turn-ended", outcome: "interrupted" });
    await stopping;
    expect(data(id)?.state).toBe("stopped");
    expect(items(id).at(-1)).toMatchObject({ kind: "turn-end", outcome: "stopped" });
  });

  test("ends when its agent's process ends, as its token is revoked", async () => {
    const { afterTurn, hold, data, report } = setup();
    const id = await afterTurn();
    hold(id, 10);
    report({ type: "exited", code: 0, signal: null });
    expect(data(id)).toMatchObject({ state: "done", hold: null });
  });

  test("ends with no change to the directory when the server stops", async () => {
    const { afterTurn, hold, sessions, changes, clock } = setup();
    const id = await afterTurn();
    hold(id, 10);
    const before = changes(id);
    await sessions.close();
    clock.advance(10 * minute);
    expect(changes(id)).toBe(before);
  });

  test("after a restart, a held session whose turn ended takes that turn's state, with no new item", async () => {
    const clock = new TestClock();
    const first = setup({ clock });
    const id = await first.afterTurn();
    first.hold(id, 10);
    const before = first.items(id);
    await first.sessions.close();
    const again = setup({ db: first.db, clock });
    expect(again.data(id)).toMatchObject({ state: "done", hold: null });
    expect(again.items(id)).toEqual(before);
  });

  test("after a restart, a held session whose turn was cut is settled as interrupted, as before", async () => {
    const clock = new TestClock();
    const first = setup({ clock });
    const id = await first.afterTurn();
    first.hold(id, 10);
    first.sessions.send({ session: id, text: "more" });
    await tick();
    await first.sessions.close();
    const again = setup({ db: first.db, clock });
    expect(again.data(id)).toMatchObject({ state: "stopped", hold: null });
    expect(again.items(id).at(-1)).toMatchObject({ kind: "turn-end", outcome: "interrupted" });
  });
});

describe("a hold and the follow-up queue", () => {
  test("a hold neither drains the queue during a turn nor stops it draining when the turn ends as done", async () => {
    const { afterTurn, hold, sessions, data, report, last, clock } = setup();
    const id = await afterTurn();
    sessions.send({ session: id, text: "second" });
    await tick();
    hold(id, 10);
    sessions.send({ session: id, text: "third", delivery: "queue" });
    sessions.setHold(id, undefined);
    hold(id, 10);
    await tick();
    expect(last().turns).toEqual(["go", "second"]);
    expect(data(id)).toMatchObject({ state: "working", queue: { count: 1 } });
    report({ type: "turn-ended", outcome: "done" });
    await tick();
    expect(last().turns).toEqual(["go", "second", "third"]);
    expect(data(id)).toMatchObject({ state: "working", queue: { count: 0 } });
    report({ type: "turn-ended", outcome: "done" });
    expect(data(id)).toMatchObject({ state: "working", hold: { reason: "pnpm build" } });
    clock.advance(10 * minute);
    expect(data(id)).toMatchObject({ state: "done", hold: null, queue: { count: 0 } });
  });

  test("a send to queue or to steer while only a hold keeps the session working starts a turn", async () => {
    const { afterTurn, hold, sessions, data, report, last } = setup();
    const id = await afterTurn();
    hold(id, 10);
    sessions.send({ session: id, text: "queued", delivery: "queue" });
    await tick();
    expect(last().turns).toEqual(["go", "queued"]);
    expect(data(id)).toMatchObject({ state: "working", queue: { count: 0 } });
    report({ type: "turn-ended", outcome: "done" });
    sessions.send({ session: id, text: "steered", delivery: "steer" });
    await tick();
    expect(last().turns).toEqual(["go", "queued", "steered"]);
    expect(last().steers).toEqual([]);
    expect(data(id)).toMatchObject({ queue: { count: 0 } });
  });
});

describe("a hold and a model switch or a compaction", () => {
  test("a model switch while only a hold keeps the session working reaches the agent and leaves the hold in place", async () => {
    const { afterTurn, hold, sessions, data, last, clock } = setup();
    const id = await afterTurn();
    hold(id, 3);
    await sessions.setModel({ session: id, model: "large", thinkingLevel: "high" });
    expect(last().modelSwitches).toEqual([{ model: "large", thinkingLevel: "high" }]);
    expect(data(id)).toMatchObject({
      state: "working",
      model: "large",
      thinkingLevel: "high",
      hold: { reason: "pnpm build" },
    });
    clock.advance(3 * minute);
    expect(data(id)).toMatchObject({ state: "done", model: "large", hold: null });
  });

  test("a compaction while only a hold keeps the session working starts a turn, and the session stays working after it until the hold ends", async () => {
    const { afterTurn, hold, sessions, data, items, report, last, clock } = setup();
    const id = await afterTurn();
    hold(id, 3);
    const before = items(id).length;
    sessions.compact({ session: id });
    await tick();
    expect(last().compactions).toBe(1);
    expect(items(id)).toHaveLength(before);
    expect(() => sessions.compact({ session: id })).toThrow(
      expect.objectContaining({ code: "session_busy" }),
    );
    report({ type: "turn-ended", outcome: "done" });
    expect(data(id)).toMatchObject({ state: "working", hold: { reason: "pnpm build" } });
    clock.advance(3 * minute);
    expect(data(id)).toMatchObject({ state: "done", hold: null });
  });
});
