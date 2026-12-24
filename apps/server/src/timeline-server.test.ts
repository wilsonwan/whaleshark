import { writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  type Cursor,
  type KnownEvent,
  type TimelineChanged,
  type TimelineItem,
} from "@whaleshark/protocol";
import { beforeAll, describe, expect, test, vi } from "vite-plus/test";
import {
  addProject,
  connect,
  home,
  start,
  startSession,
  states,
  stop,
  timeline,
  turn,
  useSessionServers,
  waitForTimeline,
  waitForUpdate,
  withoutTextChanges,
} from "./test-session-server.ts";
import type { ProtocolClient } from "./test-support.ts";

vi.setConfig({ testTimeout: 120_000 });

async function settled(client: ProtocolClient, session: string, from: number): Promise<void> {
  await client.waitForChange(
    () => {
      const seen = states(client, session, from);
      return seen.includes("working") && seen.at(-1) !== "working" ? true : undefined;
    },
    60000,
    () => `The turn did not end: ${states(client, session, from).join(", ")}`,
  );
}

async function settleScript(client: ProtocolClient, session: string, from: number): Promise<void> {
  await waitForUpdate(
    client,
    async () => {
      const last = states(client, session, from).at(-1);
      if (last !== undefined && last !== "working" && last !== "needs-you") return true;
      if (last === "needs-you") {
        for (const item of await timeline(client, session)) {
          if (item.kind !== "request" || item.outcome !== "open") continue;
          const answer =
            item.details.kind === "approval"
              ? ({ kind: "approval", choice: "once" } as const)
              : ({ kind: "question", answers: null } as const);
          await client.client.call("sessions.answer", { session, request: item.request, answer });
        }
      }
      return undefined;
    },
    60000,
    () => `The turn did not end: ${states(client, session, from).at(-1)}`,
  );
}

function timelineChanges(events: KnownEvent[], session: string): TimelineChanged[] {
  return events.flatMap((event) =>
    event.name === "timeline.changed" && event.data.session === session ? [event.data] : [],
  );
}

function changes(client: ProtocolClient, session: string, from = 0): TimelineChanged[] {
  return timelineChanges(client.events.slice(from), session);
}

async function storedPast(client: ProtocolClient, session: string, seq: number): Promise<void> {
  await waitForTimeline(
    session,
    async () => {
      const page = await client.client.call("timeline.fetch", { session });
      return page.items.some((item) => item.rev > seq) ? true : undefined;
    },
    30000,
    () => `No version came after ${seq}`,
  );
}

function merge(...lists: readonly (readonly TimelineItem[])[]): TimelineItem[] {
  const held = new Map<string, TimelineItem>();
  for (const list of lists) {
    for (const item of list) {
      const current = held.get(item.id);
      if (current === undefined || current.rev < item.rev) held.set(item.id, item);
    }
  }
  return [...held.values()].sort((a, b) => a.seq - b.seq);
}

function followOn(seq: number, events: readonly TimelineChanged[]): number {
  let held = seq;
  for (const event of events) {
    expect(event.previous).toBe(held);
    held = event.seq;
  }
  return held;
}

function textOf(item: TimelineItem): string | undefined {
  if (item.kind === "agent" || item.kind === "thinking") return item.text;
  if (item.kind === "tool" && "output" in item.tool && !item.tool.outputTruncated) {
    return item.tool.output ?? "";
  }
  return undefined;
}

function turnChanges(client: ProtocolClient, session: string, from: number, script: string) {
  const events = withoutTextChanges(client, from);
  const ended = events.findIndex(
    (event) =>
      event.name === "directory.changed" &&
      event.data.entities.some(
        (entity) =>
          entity.kind === "session" &&
          entity.id === session &&
          entity.data.state !== "working" &&
          entity.data.state !== "needs-you",
      ),
  );
  expect(ended, script).toBeGreaterThan(-1);
  return {
    before: timelineChanges(events.slice(0, ended), session),
    after: timelineChanges(events.slice(ended + 1), session),
  };
}

describe.concurrent("on one server", () => {
  useSessionServers("all");
  let project: string;

  beforeAll(async () => {
    await start("sessions", { WHALESHARK_FAKE_PACED: "1" });
    project = await addProject(await connect());
  });

  test("default: the events, merged by rev, give what timeline.fetch gives, and streamed text only grows", async () => {
    const client = await connect();
    const session = await startSession(client, "fake", project);
    const subscribed = await client.client.call("timeline.subscribe", { session });
    expect(subscribed).toMatchObject({ seq: 0, reset: true, items: [], older: false });
    const from = client.events.length;
    await client.client.call("sessions.send", { session, text: "default" });
    await settled(client, session, from);
    const events = changes(client, session);
    expect(events.length).toBeGreaterThan(5);
    const final = await timeline(client, session);
    expect(followOn(subscribed.seq, events)).toBe(Math.max(...final.map((item) => item.rev)));
    expect(merge(...events.map((event) => event.items))).toEqual(final);
    const versions = new Map<string, TimelineItem[]>();
    for (const item of events.flatMap((event) => event.items)) {
      versions.set(item.id, [...(versions.get(item.id) ?? []), item]);
    }
    let grew = 0;
    for (const list of versions.values()) {
      for (const [index, item] of list.entries()) {
        const before = list[index - 1];
        if (before === undefined) continue;
        expect(item.rev).toBeGreaterThan(before.rev);
        expect(item.seq).toBe(before.seq);
        expect(item.kind).toBe(before.kind);
        const text = textOf(item);
        const earlier = textOf(before);
        if (text !== undefined && earlier !== undefined) {
          expect(text.startsWith(earlier)).toBe(true);
          if (text.length > earlier.length) grew++;
        }
      }
    }
    expect(grew).toBeGreaterThan(3);
  });

  test("one connection on two running sessions: each event names its session and follows on by its own seq, and a second connection on one of them receives the same events", async () => {
    const client = await connect();
    const other = await connect();
    const sessions = [
      await startSession(client, "fake", project),
      await startSession(client, "fake", project),
    ];
    for (const session of sessions) await client.client.call("timeline.subscribe", { session });
    const [shared = ""] = sessions;
    await other.client.call("timeline.subscribe", { session: shared });
    const from = client.events.length;
    for (const session of sessions) {
      await client.client.call("sessions.send", { session, text: "default" });
    }
    for (const session of sessions) await settled(client, session, from);
    await settled(other, shared, 0);
    for (const session of sessions) {
      const events = changes(client, session);
      expect(events.length).toBeGreaterThan(5);
      followOn(0, events);
      expect(merge(...events.map((event) => event.items))).toEqual(await timeline(client, session));
    }
    expect(changes(other, shared)).toEqual(changes(client, shared));
    expect(timelineChanges(other.events, sessions[1] ?? "")).toEqual([]);
  });

  test("for a turn that ends done, failed, stopped, crashed, by the agent's exit, after an answer or after an item sent too late, its last items arrive before the directory change of its state", async () => {
    const client = await connect();
    const session = await startSession(client, "fake", project);
    const subscribed = await client.client.call("timeline.subscribe", { session });
    let held = subscribed.seq;
    for (const script of ["default", "fail", "slow", "crash", "exit", "approval", "bad"]) {
      const from = client.events.length;
      await client.client.call("sessions.send", { session, text: script });
      if (script === "slow") {
        await client.waitForEvent(
          (event) =>
            event.name === "timeline.changed" &&
            event.data.items.some((item) => item.kind === "agent"),
          10_000,
        );
        await client.client.call("sessions.stop", { session });
      }
      await settleScript(client, session, from);
      const final = await timeline(client, session);
      const seq = Math.max(...final.map((item) => item.rev));
      const { before, after } = turnChanges(client, session, from, script);
      held = followOn(held, before);
      expect(held, script).toBe(seq);
      expect(after, script).toEqual([]);
    }
    expect(merge(...changes(client, session).map((event) => event.items))).toEqual(
      await timeline(client, session),
    );
  });

  test("a client that leaves during slow and comes back with its cursor catches up, with no reset", async () => {
    const away = await connect();
    const session = await startSession(away, "fake", project);
    const subscribed = await away.client.call("timeline.subscribe", { session });
    await away.client.call("sessions.send", { session, text: "slow" });
    await away.waitForEvent(
      (event) =>
        event.name === "timeline.changed" && event.data.items.some((item) => item.kind === "agent"),
      10_000,
    );
    const heldEvents = changes(away, session);
    const cursor: Cursor = {
      epoch: subscribed.epoch,
      seq: followOn(subscribed.seq, heldEvents),
    };
    const held = merge(...heldEvents.map((event) => event.items));
    away.close();

    const back = await connect();
    await storedPast(back, session, cursor.seq);
    const caught = await back.client.call("timeline.subscribe", { session, cursor });
    expect(caught.reset).toBe(false);
    expect(caught.epoch).toBe(cursor.epoch);
    expect(caught.seq).toBeGreaterThan(cursor.seq);
    expect(caught.items).toHaveLength(1);
    expect(caught.items[0]).toMatchObject({ kind: "agent", streaming: true });
    expect(caught.items[0]?.rev).toBe(caught.seq);
    const from = back.events.length;
    await back.client.call("sessions.stop", { session });
    const events = changes(back, session, from);
    followOn(caught.seq, events);
    expect(merge(held, caught.items, ...events.map((event) => event.items))).toEqual(
      await timeline(back, session),
    );
  });

  test("after timeline.unsubscribe no more events of the session arrive, and the directory's still do", async () => {
    const client = await connect();
    const session = await startSession(client, "fake", project);
    await client.client.call("timeline.subscribe", { session });
    const from = client.events.length;
    await client.client.call("sessions.send", { session, text: "slow" });
    await client.waitForEvent(
      (event) =>
        event.name === "timeline.changed" && event.data.items.some((item) => item.kind === "agent"),
      10_000,
    );
    expect(await client.client.call("timeline.unsubscribe", { session })).toEqual({});
    const events = changes(client, session);
    await storedPast(client, session, events.at(-1)?.seq ?? 0);
    await client.client.call("sessions.stop", { session });
    await settled(client, session, from);
    expect(states(client, session, from)).toEqual(["working", "stopped"]);
    expect(changes(client, session)).toHaveLength(events.length);
    expect((await timeline(client, session)).at(-1)).toMatchObject({ kind: "turn-end" });
  });
});

describe("on a server of its own", () => {
  useSessionServers();

  test("a title change between turns does not end the third turn", async () => {
    await start("titles-held");
    const client = await connect();
    const session = await startSession(client);
    await client.client.call("timeline.subscribe", { session });
    expect(await turn(client, session, "usage")).toBe("done");
    expect(await turn(client, session, "usage-many-models")).toBe("done");

    const from = client.events.length;
    writeFileSync(join(home, "release-title"), "");
    const title = await client.waitForEvent(
      (event) =>
        event.name === "directory.changed" &&
        event.data.entities.some(
          (entity) =>
            entity.kind === "session" &&
            entity.id === session &&
            entity.data.title === "Task usage",
        ),
      10_000,
    );
    expect(client.events.slice(from)).toContain(title);

    const script = "usage-bad-model";
    expect(await turn(client, session, script)).toBe("done");
    const { before, after } = turnChanges(client, session, from, script);
    expect(before.flatMap((change) => change.items)).toMatchObject([
      { kind: "user", text: script },
    ]);
    expect(after).toEqual([]);
  });

  test("after SIGTERM during slow and a new server, the old cursor gets a reset whose page ends with the interrupted turn end", async () => {
    const server = await start();
    const client = await connect();
    const session = await startSession(client);
    const subscribed = await client.client.call("timeline.subscribe", { session });
    await client.client.call("sessions.send", { session, text: "slow" });
    await client.waitForEvent(
      (event) =>
        event.name === "timeline.changed" && event.data.items.some((item) => item.kind === "agent"),
      10_000,
    );
    const cursor = { epoch: subscribed.epoch, seq: followOn(0, changes(client, session)) };
    await stop(server);

    await start();
    const again = await connect();
    const result = await again.client.call("timeline.subscribe", { session, cursor });
    expect(result.reset).toBe(true);
    expect(result.epoch).not.toBe(cursor.epoch);
    expect(result.older).toBe(false);
    expect(result.items.map((item) => item.kind)).toEqual(["user", "agent", "turn-end"]);
    expect(result.items.at(-1)).toMatchObject({ kind: "turn-end", outcome: "interrupted" });
    expect(result.items).toEqual(await timeline(again, session));
  });
});
