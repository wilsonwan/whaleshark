import {
  maxSessionQueue,
  queueRestoreMs,
  untilWoken,
  type SessionState,
} from "@whaleshark/protocol";
import { describe, expect, test } from "vite-plus/test";
import { AttachmentStore } from "./attachments/store.ts";
import { fixture as piFixture } from "./pi-fixture.ts";
import { modeSwitchMs } from "./sessions.ts";
import {
  setup,
  tick,
  projectId,
  refusalOf,
  runningCommand,
  message,
  failureOf,
} from "./sessions-test-support.ts";

describe("the follow-up queue", () => {
  type Context = ReturnType<typeof setup>;
  type QueueEnding = (context: Context, id: string) => Promise<void> | void;

  const queueOf = (context: Context, id: string) => context.sessions.queue({ session: id }).entries;
  const summary = (context: Context, id: string) =>
    context.directory.get("session", id)?.data.queue;
  const userTexts = (context: Context, id: string) =>
    context.items(id).flatMap((item) => (item.kind === "user" ? [item.text] : []));
  const queueSend = (context: Context, id: string, text: string) =>
    context.sessions.send({ session: id, text, delivery: "queue" });
  const steerSend = (context: Context, id: string, text: string) =>
    context.sessions.send({ session: id, text, delivery: "steer" });
  const ends = async (context: Context) => {
    context.report({ type: "turn-ended", outcome: "done" });
    await tick();
  };
  const sessionChanges = (context: Context, id: string) => {
    const states: (SessionState | undefined)[] = [];
    context.directory.subscribe(undefined, (change) => {
      for (const entity of change.entities) {
        if (entity.kind === "session" && entity.id === id) states.push(entity.data.state);
      }
    });
    return states;
  };
  const ticks = async (count: number) => {
    for (let index = 0; index < count; index++) await tick();
  };

  const otherEndings: [string, QueueEnding, SessionState][] = [
    [
      "failed",
      ({ report }) => report({ type: "turn-ended", outcome: "failed", error: "It broke" }),
      "error",
    ],
    [
      "stopped",
      async ({ sessions, report }, id) => {
        const stopping = sessions.stop({ session: id });
        report({ type: "turn-ended", outcome: "interrupted" });
        await stopping;
      },
      "stopped",
    ],
    [
      "ended by the agent's exit",
      ({ report }) => report({ type: "exited", code: 1, signal: null }),
      "error",
    ],
  ];

  describe("sending", () => {
    test.each([
      ["queue", { steer: true }],
      ["steer", { steer: false }],
    ] as const)(
      "a %s send while no turn runs starts a turn (steering %o), and the queue stays as it was",
      async (delivery, capabilities) => {
        const context = setup({ capabilities });
        const { id } = context.sessions.start({ project: projectId, agent: "test" }).session;
        context.sessions.send({ session: id, text: "now", delivery });
        await tick();
        expect(context.state(id)).toBe("working");
        expect(context.opened[0]?.turns).toEqual(["now"]);
        expect(summary(context, id)).toEqual({ count: 0, version: 0 });
        expect(queueOf(context, id)).toEqual([]);
      },
    );

    test("a queue send while no turn runs starts a turn even when follow-ups wait, and they run after it", async () => {
      const context = setup();
      const id = await context.running();
      queueSend(context, id, "waiting");
      context.report({ type: "turn-ended", outcome: "interrupted" });
      context.sessions.send({ session: id, text: "now", delivery: "queue" });
      await tick();
      expect(context.last().turns).toEqual(["go", "now"]);
      await ends(context);
      expect(context.last().turns).toEqual(["go", "now", "waiting"]);
    });

    test("a start send while a turn runs is still refused with session_busy", async () => {
      const context = setup();
      const id = await context.running();
      expect(
        refusalOf(() => context.sessions.send({ session: id, text: "again", delivery: "start" })),
      ).toEqual({
        code: "session_busy",
        message: "The session is working on a turn, so it cannot take a message",
      });
      expect(summary(context, id)).toEqual({ count: 0, version: 0 });
    });

    test("a queue send while a turn runs adds a follow-up at the end in one directory change, sets lastActivity, and hands nothing to the agent", async () => {
      const context = setup();
      const { clock, directory, last, logs } = context;
      const id = await context.running();
      const states = sessionChanges(context, id);
      clock.advance(1000);
      const firstAt = clock.time;
      queueSend(context, id, "Then update the changelog");
      expect(states).toEqual(["working"]);
      clock.advance(1000);
      queueSend(context, id, "And bump the version");
      expect(states).toEqual(["working", "working"]);
      const entries = queueOf(context, id);
      expect(entries).toEqual([
        {
          id: expect.stringMatching(/^[A-Za-z0-9-]{1,64}$/),
          kind: "follow-up",
          text: "Then update the changelog",
          at: firstAt,
        },
        {
          id: expect.stringMatching(/^[A-Za-z0-9-]{1,64}$/),
          kind: "follow-up",
          text: "And bump the version",
          at: clock.time,
        },
      ]);
      expect(entries[0]?.id).not.toBe(entries[1]?.id);
      expect(summary(context, id)).toEqual({ count: 2, version: 2 });
      expect(directory.get("session", id)?.data.lastActivity).toBe(clock.time);
      expect(last().turns).toEqual(["go"]);
      expect(last().steers).toEqual([]);
      expect(userTexts(context, id)).toEqual(["go"]);
      expect(logs).toContain(
        `Queued the message ${entries[0]?.id} in session ${id} as a follow-up`,
      );
      expect(logs.join("\n")).not.toContain("changelog");
    });

    test("a steer send while a turn runs adds a steer and hands it to the agent at once", async () => {
      const context = setup();
      const id = await context.running();
      steerSend(context, id, "Look at the tests too");
      const [entry] = queueOf(context, id);
      expect(entry).toMatchObject({ kind: "steer", text: "Look at the tests too" });
      expect(context.last().steers).toEqual([{ key: entry?.id, text: "Look at the tests too" }]);
      expect(summary(context, id)).toEqual({ count: 1, version: 1 });
      expect(context.logs).toContain(
        `Queued the message ${entry?.id} in session ${id} to steer the running turn`,
      );
      expect(context.logs).toContain(
        `Handed the queued message ${entry?.id} of session ${id} to its agent`,
      );
      expect(context.logs.join("\n")).not.toContain("Look at the tests");
    });

    test("a steer send to an agent that does not steer, while a turn runs, fails with unsupported and changes nothing", async () => {
      const context = setup({ capabilities: { steer: false } });
      const id = await context.running();
      const before = context.directory.get("session", id)?.data;
      context.clock.advance(1000);
      expect(refusalOf(() => steerSend(context, id, "Also this"))).toEqual({
        code: "unsupported",
        message: 'The agent "test" cannot take a message during a turn',
      });
      expect(context.directory.get("session", id)?.data).toEqual(before);
      expect(queueOf(context, id)).toEqual([]);
      expect(context.last().steers).toEqual([]);
      queueSend(context, id, "Also this");
      expect(summary(context, id)).toEqual({ count: 1, version: 1 });
    });
  });

  describe("steering", () => {
    test("a steer sent while the adapter session opens waits, and is handed once the turn started", async () => {
      const context = setup();
      const { sessions, failures, opened } = context;
      let release = () => {};
      failures.hold = new Promise<void>((resolve) => (release = resolve));
      const { id } = sessions.start({ project: projectId, agent: "test" }).session;
      sessions.send({ session: id, text: "go" });
      await tick();
      steerSend(context, id, "Also this");
      expect(opened).toHaveLength(0);
      release();
      await ticks(3);
      const [entry] = queueOf(context, id);
      expect(opened[0]?.turns).toEqual(["go"]);
      expect(opened[0]?.steers).toEqual([{ key: entry?.id, text: "Also this" }]);
      steerSend(context, id, "And this");
      expect(opened[0]?.steers).toHaveLength(2);
    });

    test("a steer sent before the turn's start reaches an open agent waits for the start", async () => {
      const context = setup();
      const id = await context.running();
      await ends(context);
      context.sessions.send({ session: id, text: "next" });
      steerSend(context, id, "Also this");
      expect(context.last().steers).toEqual([]);
      await tick();
      expect(context.last().turns).toEqual(["go", "next"]);
      expect(context.last().steers).toHaveLength(1);
    });

    test("a steer sent while the turn is being stopped is not handed, and becomes a follow-up", async () => {
      const context = setup();
      const id = await context.running();
      const stopping = context.sessions.stop({ session: id });
      steerSend(context, id, "Also this");
      expect(context.last().steers).toEqual([]);
      context.report({ type: "turn-ended", outcome: "interrupted" });
      await stopping;
      expect(queueOf(context, id).map(({ kind }) => kind)).toEqual(["follow-up"]);
    });

    test("a steer sent while a trust request is open waits, and is handed once the project is trusted and the agent opens", async () => {
      const context = setup({ trust: "ask" });
      const { sessions, opened, state } = context;
      const { id } = sessions.start({ project: projectId, agent: "test" }).session;
      sessions.send({ session: id, text: "go" });
      await tick();
      expect(state(id)).toBe("needs-you");
      steerSend(context, id, "Also this");
      const request = context.items(id).find((item) => item.kind === "request");
      sessions.answer({
        session: id,
        request: request?.kind === "request" ? request.request : "",
        answer: { kind: "trust", trusted: true },
      });
      await ticks(3);
      const [entry] = queueOf(context, id);
      expect(opened[0]?.steers).toEqual([{ key: entry?.id, text: "Also this" }]);
    });

    test("a steer sent while the session needs you on an approval is handed at once", async () => {
      const context = setup();
      const id = await context.running();
      context.report({
        type: "request",
        key: "approve",
        details: {
          kind: "approval",
          title: "Run a command",
          reason: null,
          subject: { kind: "command", command: "make" },
          choices: [
            { id: "yes", label: "Allow", allows: true },
            { id: "no", label: "Deny", allows: false },
          ],
        },
      });
      expect(context.state(id)).toBe("needs-you");
      steerSend(context, id, "Also this");
      expect(context.last().steers).toHaveLength(1);
    });

    test("a taken message removes its entry and adds a user item after what came before it, in one transaction and one directory change", async () => {
      const context = setup();
      const { report, clock, logs } = context;
      const id = await context.running();
      report({ type: "item-added", key: "c", content: runningCommand });
      steerSend(context, id, "Also this");
      const [entry] = queueOf(context, id);
      const states = sessionChanges(context, id);
      clock.advance(500);
      report({ type: "message-taken", key: entry?.id as string });
      expect(context.items(id).map((item) => item.kind)).toEqual(["user", "tool", "user"]);
      expect(context.items(id).at(-1)).toMatchObject({
        kind: "user",
        text: "Also this",
        continuesTurn: true,
        time: clock.time,
      });
      expect(queueOf(context, id)).toEqual([]);
      expect(summary(context, id)).toEqual({ count: 0, version: 2 });
      expect(states).toEqual(["working"]);
      expect(logs).toContain(`The agent of session ${id} took the queued message ${entry?.id}`);
      report({ type: "item-added", key: "m", content: message("Steered", false) });
      await ends(context);
      expect(context.items(id).map((item) => item.kind)).toEqual(["user", "tool", "user", "agent"]);
      expect(context.last().turns).toEqual(["go"]);
    });

    test.each(otherEndings)(
      "untaken steers become follow-ups at the front, in the order sent, when the turn is %s, and nothing runs",
      async (_, ending, settled) => {
        const context = setup();
        const id = await context.running();
        queueSend(context, id, "follow-up");
        steerSend(context, id, "first steer");
        steerSend(context, id, "second steer");
        const sent = queueOf(context, id);
        await ending(context, id);
        await tick();
        expect(context.state(id)).toBe(settled);
        expect(queueOf(context, id).map(({ kind, text }) => ({ kind, text }))).toEqual([
          { kind: "follow-up", text: "first steer" },
          { kind: "follow-up", text: "second steer" },
          { kind: "follow-up", text: "follow-up" },
        ]);
        expect(summary(context, id)).toEqual({ count: 3, version: 4 });
        expect(context.opened.flatMap((record) => record.turns)).toEqual(["go"]);
        expect(userTexts(context, id)).toEqual(["go"]);
        for (const entry of sent.slice(1)) {
          expect(context.logs).toContain(
            `Turned the queued message ${entry.id} of session ${id} back into a follow-up: the agent did not take it`,
          );
        }
      },
    );

    test("an untaken steer of a turn that ends normally becomes a follow-up at the front, and starts the next turn at once", async () => {
      const context = setup();
      const id = await context.running();
      queueSend(context, id, "follow-up");
      steerSend(context, id, "steer");
      await ends(context);
      expect(context.last().turns).toEqual(["go", "steer"]);
      expect(queueOf(context, id).map(({ text }) => text)).toEqual(["follow-up"]);
      expect(userTexts(context, id)).toEqual(["go", "steer"]);
      expect(context.items(id).at(-1)).not.toHaveProperty("continuesTurn");
    });

    test("a steer handed before a late mode switch closed the agent is a follow-up afterwards, never handed again, and runs once at the next normal end", async () => {
      const context = setup({ defaultMode: "ask" });
      const { sessions, manual, pending, opened, clock, state } = context;
      manual.switches = true;
      const id = await context.running();
      steerSend(context, id, "steer");
      const failure = failureOf(sessions.setMode({ session: id, mode: "full-access" }));
      clock.advance(modeSwitchMs);
      expect((await failure).code).toBe("timed_out");
      pending[0]?.settle({ outcome: "switched" });
      await tick();
      expect(state(id)).toBe("error");
      expect(opened[0]?.closes).toBe(1);
      expect(queueOf(context, id).map(({ kind, text }) => ({ kind, text }))).toEqual([
        { kind: "follow-up", text: "steer" },
      ]);
      sessions.send({ session: id, text: "again" });
      await tick();
      expect(opened[1]?.steers).toEqual([]);
      await ends(context);
      expect(opened[1]?.turns).toEqual(["again", "steer"]);
      expect(opened[0]?.steers).toHaveLength(1);
      expect(queueOf(context, id)).toEqual([]);
    });
  });

  describe("draining", () => {
    test("after each normal end the oldest follow-up starts the next turn, one per turn, until the queue is empty", async () => {
      const context = setup();
      const { clock, directory, last, logs } = context;
      const id = await context.running();
      clock.advance(1000);
      queueSend(context, id, "one");
      clock.advance(1000);
      queueSend(context, id, "two");
      const [first, second] = queueOf(context, id);
      clock.advance(1000);
      const states = sessionChanges(context, id);
      await ends(context);
      expect(states).toEqual(["done", "working"]);
      expect(last().turns).toEqual(["go", "one"]);
      expect(context.items(id).at(-1)).toMatchObject({
        kind: "user",
        text: "one",
        time: clock.time,
      });
      expect(directory.get("session", id)?.data.lastActivity).toBe(clock.time);
      expect(queueOf(context, id)).toEqual([second]);
      expect(summary(context, id)).toEqual({ count: 1, version: 3 });
      expect(logs).toContain(`Sent the queued message ${first?.id} of session ${id} as a new turn`);
      await ends(context);
      expect(last().turns).toEqual(["go", "one", "two"]);
      await ends(context);
      expect(context.state(id)).toBe("done");
      expect(last().turns).toEqual(["go", "one", "two"]);
      expect(userTexts(context, id)).toEqual(["go", "one", "two"]);
      expect(summary(context, id)).toEqual({ count: 0, version: 4 });
    });

    test("a steer Pi queued without confirming consumption waits for Send now", async () => {
      const context = setup({ agent: "pi" });
      const session = await context.running();
      steerSend(context, session, "word");
      const { key, text } = context.last().steers[0]!;
      const pi = piFixture();
      pi.running();
      pi.pi.steer(key, text, []);
      pi.reply(3, { disposition: "queued" });
      pi.send({ type: "queue_update", steering: [] });
      pi.settle();
      for (const event of pi.events) context.report(event);
      await tick();
      expect(context.state(session)).toBe("error");
      queueSend(context, session, "continue");
      await tick();
      await ends(context);
      expect(queueOf(context, session)).toMatchObject([{ id: key, held: true }]);
      expect(userTexts(context, session)).toEqual(["go", "continue"]);
      context.sessions.sendQueued({ session, entry: key });
      await tick();
      expect(userTexts(context, session)).toEqual(["go", "continue", "word"]);
    });

    test("a reply cut short by Pi's output limit leaves the follow-up queued", async () => {
      const context = setup({ agent: "pi" });
      const id = await context.running();
      queueSend(context, id, "next");
      const pi = piFixture();
      pi.running();
      pi.send({
        type: "message_end",
        message: {
          role: "assistant",
          stopReason: "length",
          content: [{ type: "text", text: "Partly" }],
        },
      });
      pi.settle();
      for (const event of pi.events) context.report(event);
      await tick();
      expect(queueOf(context, id).map(({ text }) => text)).toEqual(["next"]);
      expect(context.state(id)).toBe("error");
      expect(context.last().turns).toEqual(["go"]);
    });

    test.each(otherEndings)(
      "after a turn %s the queue waits, and the next normal end drains it",
      async (_, ending) => {
        const context = setup();
        const id = await context.running();
        queueSend(context, id, "one");
        queueSend(context, id, "two");
        await ending(context, id);
        await tick();
        expect(context.opened.flatMap((record) => record.turns)).toEqual(["go"]);
        expect(queueOf(context, id).map(({ text }) => text)).toEqual(["one", "two"]);
        context.sessions.send({ session: id, text: "again" });
        await tick();
        await ends(context);
        await ends(context);
        expect(context.opened.flatMap((record) => record.turns)).toEqual([
          "go",
          "again",
          "one",
          "two",
        ]);
      },
    );

    test("a drained turn that cannot start fails, and the rest of the queue waits", async () => {
      const context = setup();
      const id = await context.running();
      queueSend(context, id, "one");
      queueSend(context, id, "two");
      context.failures.turn = new Error("The agent cannot start");
      await ends(context);
      await tick();
      expect(context.state(id)).toBe("error");
      expect(userTexts(context, id)).toEqual(["go", "one"]);
      expect(queueOf(context, id).map(({ text }) => text)).toEqual(["two"]);
    });

    test("a server that stops drains nothing", async () => {
      const context = setup();
      const id = await context.running();
      queueSend(context, id, "one");
      const report = context.last().options.report;
      await context.sessions.close();
      report({ type: "turn-ended", outcome: "done" });
      expect(context.last().turns).toEqual(["go"]);
      expect(queueOf(context, id)).toHaveLength(1);
    });
  });

  describe("removing", () => {
    test("unqueue removes a follow-up in one directory change; an unknown id is not_found and a steer already_sent", async () => {
      const context = setup();
      const { sessions, logs } = context;
      const id = await context.running();
      queueSend(context, id, "one");
      queueSend(context, id, "two");
      steerSend(context, id, "steer");
      const [first, second, steer] = queueOf(context, id);
      const states = sessionChanges(context, id);
      expect(sessions.unqueue({ session: id, entry: first?.id as string })).toEqual({});
      expect(states).toEqual(["working"]);
      expect(queueOf(context, id)).toEqual([second, steer]);
      expect(summary(context, id)).toEqual({ count: 2, version: 4 });
      expect(logs).toContain(`Removed the queued message ${first?.id} from session ${id}`);
      expect(
        refusalOf(() => sessions.unqueue({ session: id, entry: first?.id as string })),
      ).toEqual({
        code: "not_found",
        message: `The session has no queued message with the id "${first?.id}"`,
      });
      expect(
        refusalOf(() => sessions.unqueue({ session: id, entry: steer?.id as string })),
      ).toEqual({
        code: "already_sent",
        message:
          "The message was already handed to the agent, so it cannot be removed from the queue",
      });
      expect(summary(context, id)).toEqual({ count: 2, version: 4 });
    });

    test.each(["unqueue", "sendQueued"] as const)(
      "a stale queue action cannot %s an edit",
      async (action) => {
        const context = setup();
        const session = await context.running();
        queueSend(context, session, "old");
        const entry = queueOf(context, session)[0]!.id;
        context.sessions.editQueued({ session, entry, text: "new" });
        const stale = { session, entry, revision: 0 };
        expect(refusalOf(() => context.sessions[action](stale))).toMatchObject({
          code: "conflict",
        });
        expect(queueOf(context, session)).toMatchObject([{ text: "new", revision: 1 }]);
        expect(context.last().steers).toEqual([]);
        context.sessions[action]({ ...stale, revision: 1 });
        expect(queueOf(context, session).map((row) => row.kind)).toEqual(
          action === "unqueue" ? [] : ["steer"],
        );
      },
    );

    test("uncertain delivery still needs Send now after an edit and a later turn", async () => {
      const context = setup();
      const session = await context.running();
      steerSend(context, session, "maybe");
      const entry = queueOf(context, session)[0]!.id;
      context.report({ type: "message-pending", key: entry, pending: true });
      context.report({ type: "turn-ended", outcome: "failed", error: "lost" });
      await tick();
      context.sessions.editQueued({ session, entry, text: "edited" });
      queueSend(context, session, "next");
      await tick();
      queueSend(context, session, "later");
      await ends(context);
      await ends(context);
      expect(queueOf(context, session)).toMatchObject([{ id: entry, held: true, revision: 1 }]);
      expect(userTexts(context, session)).toEqual(["go", "next", "later"]);
      context.sessions.sendQueued({ session, entry, revision: 1 });
      await tick();
      expect(userTexts(context, session)).toEqual(["go", "next", "later", "edited"]);
    });

    test("a stale edit cannot replace a newer message and its attachment", async () => {
      const context = setup();
      const session = await context.running();
      queueSend(context, session, "one");
      const open = () => {
        const { id: entry, revision } = queueOf(context, session)[0]!;
        return { session, entry, revision };
      };
      const phone = open();
      const desktop = open();
      const file = "00000000-0000-4000-8000-000000000001";
      new AttachmentStore(context.db).insert({
        id: file,
        kind: "file",
        name: "a.txt",
        file: "a.txt",
        size: 1,
        mediaType: null,
        since: context.clock.now(),
      });
      context.sessions.editQueued({ ...phone, text: "read this", attachments: [file] });
      const saved = queueOf(context, session);
      expect(saved[0]).toMatchObject({ text: "read this", attachments: [{ id: file }] });
      expect(
        refusalOf(() => context.sessions.editQueued({ ...desktop, text: "mine" })),
      ).toMatchObject({ code: "conflict" });
      expect(queueOf(context, session)).toEqual(saved);
      expect(summary(context, session)).toEqual({ count: 1, version: 2 });
    });

    test("a revision survives undo and a restart and belongs only to its message", async () => {
      const context = setup();
      const session = await context.running();
      queueSend(context, session, "one");
      const entry = queueOf(context, session)[0]!.id;
      context.sessions.editQueued({ session, entry, text: "two" });
      const { revision } = queueOf(context, session)[0]!;
      expect(revision).toBe(1);
      context.sessions.unqueue({ session, entry, revision });
      context.sessions.restoreQueued({ session, entry });
      queueSend(context, session, "another");
      await context.sessions.close();
      const next = setup({ db: context.db, clock: context.clock });
      next.sessions.editQueued({ session, entry, revision, text: "three" });
      expect(
        refusalOf(() => next.sessions.editQueued({ session, entry, revision, text: "four" })),
      ).toMatchObject({ code: "conflict" });
      expect(queueOf(next, session)[0]).toMatchObject({ text: "three", revision: 2 });
    });

    test("editQueued changes a follow-up in its place, and the agent gets the new text", async () => {
      const context = setup();
      const { sessions, logs } = context;
      const id = await context.running();
      queueSend(context, id, "one");
      queueSend(context, id, "two");
      steerSend(context, id, "steer");
      const [first, second, steer] = queueOf(context, id);
      const states = sessionChanges(context, id);
      const edit = (entry: string | undefined, text: string) =>
        sessions.editQueued({ session: id, entry: entry as string, text });
      expect(edit(first?.id, "changed")).toEqual({});
      expect(states).toEqual(["working"]);
      expect(queueOf(context, id)).toEqual([
        { ...first, text: "changed", revision: 1 },
        second,
        steer,
      ]);
      expect(summary(context, id)).toEqual({ count: 3, version: 4 });
      expect(logs).toContain(`Changed the queued message ${first?.id} in session ${id}`);
      expect(refusalOf(() => edit(steer?.id, "late"))).toEqual({
        code: "already_sent",
        message: "The message was already handed to the agent, so it cannot be changed",
      });
      expect(refusalOf(() => edit("gone", "late"))).toMatchObject({ code: "not_found" });
      sessions.unqueue({ session: id, entry: second?.id as string });
      await ends(context);
      await ends(context);
      expect(userTexts(context, id)).toEqual(["go", "steer", "changed"]);
      expect(refusalOf(() => edit(first?.id, "late"))).toMatchObject({ code: "not_found" });
    });

    test("an entry that drained into a turn is not_found, and one removed never runs", async () => {
      const context = setup();
      const { sessions } = context;
      const id = await context.running();
      queueSend(context, id, "one");
      queueSend(context, id, "two");
      const [first, second] = queueOf(context, id);
      await ends(context);
      expect(
        refusalOf(() => sessions.unqueue({ session: id, entry: first?.id as string })),
      ).toMatchObject({ code: "not_found" });
      sessions.unqueue({ session: id, entry: second?.id as string });
      await ends(context);
      expect(context.last().turns).toEqual(["go", "one"]);
      expect(context.state(id)).toBe("done");
    });
  });

  describe("order, sending now and putting back", () => {
    const texts = (context: Context, id: string) => queueOf(context, id).map(({ text }) => text);
    const threeQueued = async (context: Context) => {
      const id = await context.running();
      for (const text of ["one", "two", "three"]) queueSend(context, id, text);
      return { id, entries: queueOf(context, id).map((entry) => entry.id) };
    };

    test("a moved message is sent in its new place, also after a restart", async () => {
      const context = setup();
      const { sessions } = context;
      const { id, entries } = await threeQueued(context);
      const [one, two, three] = entries as [string, string, string];
      const states = sessionChanges(context, id);
      sessions.moveQueued({ session: id, entry: three, before: one });
      expect(texts(context, id)).toEqual(["three", "one", "two"]);
      expect(states).toEqual(["working"]);
      sessions.moveQueued({ session: id, entry: one, before: null });
      sessions.moveQueued({ session: id, entry: two, before: two });
      expect(texts(context, id)).toEqual(["three", "two", "one"]);
      expect(summary(context, id)).toEqual({ count: 3, version: 5 });
      expect(
        refusalOf(() => sessions.moveQueued({ session: id, entry: one, before: "gone" })),
      ).toMatchObject({ code: "not_found" });
      steerSend(context, id, "steer");
      const steer = queueOf(context, id).at(-1)!.id;
      expect(
        refusalOf(() => sessions.moveQueued({ session: id, entry: steer, before: one })),
      ).toMatchObject({ code: "already_sent" });
      await sessions.close();
      const next = setup({ db: context.db, clock: context.clock });
      expect(texts(next, id)).toEqual(["steer", "three", "two", "one"]);
    });

    test("send now hands a waiting message to the running turn, and starts a turn when none runs", async () => {
      const context = setup();
      const { sessions } = context;
      const { id, entries } = await threeQueued(context);
      const [, two, three] = entries as [string, string, string];
      sessions.snooze({ session: id, until: untilWoken });
      sessions.sendQueued({ session: id, entry: two });
      expect(context.directory.get("session", id)?.data.snoozedUntil).toBeNull();
      expect(queueOf(context, id).map(({ kind, text }) => [text, kind])).toEqual([
        ["one", "follow-up"],
        ["two", "steer"],
        ["three", "follow-up"],
      ]);
      expect(refusalOf(() => sessions.sendQueued({ session: id, entry: two }))).toMatchObject({
        code: "already_sent",
      });
      const stopping = sessions.stop({ session: id });
      context.report({ type: "turn-ended", outcome: "interrupted" });
      await stopping;
      expect(context.state(id)).toBe("stopped");
      sessions.snooze({ session: id, until: untilWoken });
      sessions.sendQueued({ session: id, entry: three });
      expect(context.directory.get("session", id)?.data.snoozedUntil).toBeNull();
      await tick();
      expect(context.state(id)).toBe("working");
      expect(userTexts(context, id)).toEqual(["go", "three"]);
      expect(texts(context, id)).toEqual(["two", "one"]);
    });

    test("send now is refused while the agent runs and cannot be steered", async () => {
      const context = setup({ capabilities: { steer: false } });
      const { id, entries } = await threeQueued(context);
      expect(
        refusalOf(() => context.sessions.sendQueued({ session: id, entry: entries[0]! })),
      ).toMatchObject({ code: "unsupported" });
      expect(texts(context, id)).toEqual(["one", "two", "three"]);
    });

    test("removed messages come back to their places in either order", async () => {
      const context = setup();
      const { sessions } = context;
      const { id, entries } = await threeQueued(context);
      const [one, two] = entries as [string, string, string];
      const orders = [
        [one, two],
        [two, one],
      ];
      for (const remove of orders) {
        for (const back of orders) {
          for (const entry of remove) sessions.unqueue({ session: id, entry });
          expect(texts(context, id)).toEqual(["three"]);
          for (const entry of back) sessions.restoreQueued({ session: id, entry });
          expect(texts(context, id)).toEqual(["one", "two", "three"]);
        }
      }
      const { version } = summary(context, id)!;
      sessions.restoreQueued({ session: id, entry: one });
      expect(summary(context, id)).toEqual({ count: 3, version });
    });

    test.each([
      ["a new arrival between removals", false, ["one", "two", "three"]],
      ["a move between removals", true, ["three", "one", "two", "four"]],
    ] as const)("Undo preserves the order after %s", async (_, move, expected) => {
      const context = setup();
      const { sessions } = context;
      const session = await context.running();
      queueSend(context, session, "one");
      queueSend(context, session, "two");
      const [one, two] = queueOf(context, session);
      sessions.unqueue({ session, entry: one!.id });
      queueSend(context, session, "three");
      if (move) {
        const three = queueOf(context, session)[1]!;
        sessions.moveQueued({ session, entry: three.id, before: two!.id });
      }
      sessions.unqueue({ session, entry: two!.id });
      if (move) queueSend(context, session, "four");
      sessions.restoreQueued({ session, entry: one!.id });
      expect(texts(context, session)).toEqual(expected.filter((text) => text !== "two"));
      sessions.restoreQueued({ session, entry: two!.id });
      expect(texts(context, session)).toEqual(expected);
    });

    test.each(["move", "stop"])(
      "Undo keeps the original order when a new message moves to the front by %s",
      async (action) => {
        const context = setup();
        const { sessions } = context;
        const session = await context.running();
        queueSend(context, session, "one");
        queueSend(context, session, "two");
        const [one, two] = queueOf(context, session);
        sessions.unqueue({ session, entry: two!.id });
        if (action === "move") {
          queueSend(context, session, "three");
          const three = queueOf(context, session)[1]!;
          sessions.moveQueued({ session, entry: three.id, before: one!.id });
          queueSend(context, session, "four");
        } else {
          steerSend(context, session, "three");
          queueSend(context, session, "four");
          const stopping = sessions.stop({ session });
          context.report({ type: "turn-ended", outcome: "interrupted" });
          await stopping;
        }
        expect(texts(context, session)).toEqual(["three", "one", "four"]);
        sessions.restoreQueued({ session, entry: two!.id });
        expect(texts(context, session)).toEqual(["three", "one", "two", "four"]);
      },
    );

    test("a message put back after the turn ended is sent, and one removed too long ago stays away", async () => {
      const context = setup();
      const { sessions, clock } = context;
      const id = await context.running();
      queueSend(context, id, "one");
      const entry = queueOf(context, id)[0]!.id;
      sessions.unqueue({ session: id, entry });
      await ends(context);
      expect(context.state(id)).toBe("done");
      sessions.restoreQueued({ session: id, entry });
      await tick();
      expect(userTexts(context, id)).toEqual(["go", "one"]);
      queueSend(context, id, "two");
      const late = queueOf(context, id)[0]!.id;
      sessions.unqueue({ session: id, entry: late });
      clock.advance(queueRestoreMs + 1);
      expect(refusalOf(() => sessions.restoreQueued({ session: id, entry: late }))).toMatchObject({
        code: "not_found",
      });
    });
  });

  describe("limits", () => {
    test("a session holds at most 20 entries: the 21st queue or steer is queue_full, and nothing changes", async () => {
      expect(maxSessionQueue).toBe(20);
      const context = setup();
      const { sessions, clock, directory } = context;
      const id = await context.running();
      for (let index = 0; index < 20; index++) {
        if (index % 2 === 0) queueSend(context, id, `follow-up ${index}`);
        else steerSend(context, id, `steer ${index}`);
      }
      const before = directory.get("session", id)?.data;
      clock.advance(1000);
      for (const send of [queueSend, steerSend]) {
        expect(refusalOf(() => send(context, id, "one more"))).toEqual({
          code: "queue_full",
          message:
            "The session's queue already holds 20 messages, its most, so it cannot take another",
        });
      }
      expect(directory.get("session", id)?.data).toEqual(before);
      expect(queueOf(context, id)).toHaveLength(20);
      const [first] = queueOf(context, id);
      sessions.unqueue({ session: id, entry: first?.id as string });
      queueSend(context, id, "one more");
      expect(summary(context, id)?.count).toBe(20);
    });

    test("the server's limit comes from its options, and entries freed by draining make room", async () => {
      const context = setup({ maxQueued: 2 });
      const id = await context.running();
      queueSend(context, id, "one");
      queueSend(context, id, "two");
      expect(refusalOf(() => queueSend(context, id, "three"))).toEqual({
        code: "queue_full",
        message: "The server already holds 2 queued messages, its most, so it cannot take another",
      });
      await ends(context);
      queueSend(context, id, "three");
      expect(queueOf(context, id).map(({ text }) => text)).toEqual(["two", "three"]);
    });

    test("the count of entries across sessions is read again at a restart", async () => {
      const first = setup({ maxQueued: 2 });
      const id = await first.running();
      queueSend(first, id, "one");
      queueSend(first, id, "two");
      await first.sessions.close();
      const next = setup({ db: first.db, clock: first.clock, maxQueued: 2 });
      const other = await next.running();
      expect(refusalOf(() => queueSend(next, other, "three"))).toMatchObject({
        code: "queue_full",
      });
    });
  });

  describe("dropped events", () => {
    test("a taken message for a key it does not know, for one taken already, or while no turn runs is dropped and logged", async () => {
      const context = setup();
      const { report, dropped } = context;
      const id = await context.running();
      steerSend(context, id, "steer");
      queueSend(context, id, "follow-up");
      const [steer, followUp] = queueOf(context, id);
      report({ type: "message-taken", key: "never-handed" });
      report({ type: "message-taken", key: followUp?.id as string });
      report({ type: "message-taken", key: steer?.id as string });
      report({ type: "message-taken", key: steer?.id as string });
      report({ type: "turn-ended", outcome: "interrupted" });
      report({ type: "message-taken", key: followUp?.id as string });
      const unknown = `Dropped an event of session ${id}: a taken message whose key is not a steer waiting in the queue`;
      expect(dropped(id)).toEqual([
        unknown,
        unknown,
        unknown,
        `Dropped an event of session ${id}: a taken message while no turn runs`,
      ]);
      expect(userTexts(context, id)).toEqual(["go", "steer"]);
      expect(queueOf(context, id).map(({ text }) => text)).toEqual(["follow-up"]);
    });
  });

  describe("restarts", () => {
    test("a turn cut by a server stop with an untaken steer: at the next start the steer is a follow-up at the front, and nothing runs", async () => {
      const first = setup();
      const id = await first.running();
      queueSend(first, id, "one");
      steerSend(first, id, "steer");
      queueSend(first, id, "two");
      await first.sessions.close();
      const next = setup({ db: first.db, clock: first.clock });
      await tick();
      expect(next.state(id)).toBe("stopped");
      expect(queueOf(next, id).map(({ kind, text }) => ({ kind, text }))).toEqual([
        { kind: "follow-up", text: "steer" },
        { kind: "follow-up", text: "one" },
        { kind: "follow-up", text: "two" },
      ]);
      expect(summary(next, id)).toEqual({ count: 3, version: 4 });
      expect(next.opened).toHaveLength(0);
      const [steer] = queueOf(next, id);
      expect(next.logs).toContain(
        `Turned the queued message ${steer?.id} of session ${id} back into a follow-up: the agent did not take it`,
      );
      next.sessions.send({ session: id, text: "again" });
      await tick();
      await ends(next);
      expect(next.last().turns).toEqual([
        expect.stringMatching(/^\[From Whaleshark.*reached you:\n\ngo\n\nagain$/s),
        "steer",
      ]);
    });

    test("a turn that ended normally before the next one started is not settled again at the next start, and nothing is sent", async () => {
      const first = setup();
      const id = await first.running();
      queueSend(first, id, "one");
      const stopping = first.sessions.stop({ session: id });
      first.report({ type: "turn-ended", outcome: "interrupted" });
      await stopping;
      await first.sessions.close();
      first.db.prepare("UPDATE sessions SET state = 'done' WHERE id = ?").run(id);
      const items = first.items(id).length;
      const next = setup({ db: first.db, clock: first.clock });
      await tick();
      expect(next.state(id)).toBe("done");
      expect(next.items(id)).toHaveLength(items);
      expect(next.logs.filter((line) => line.startsWith("Recorded the turn"))).toEqual([]);
      expect(next.opened).toHaveLength(0);
      expect(queueOf(next, id).map(({ text }) => text)).toEqual(["one"]);
      expect(summary(next, id)).toEqual({ count: 1, version: 1 });
    });
  });
});
