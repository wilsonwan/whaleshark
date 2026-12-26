import type { DatabaseSync } from "node:sqlite";
import type { KnownItem, TimelineItem } from "@whaleshark/protocol";
import { describe, expect, test } from "vite-plus/test";
import type { AdapterEvent } from "./adapter.ts";
import { goOnAfterMs } from "./cut-off.ts";
import { defaultSubagentSettings } from "./settings.ts";
import { MethodError } from "./method-error.ts";
import { idleCloseMs, sender, Sessions } from "./sessions.ts";
import {
  setup,
  runningCommand,
  commandTool,
  tick,
  refusalOf,
  projectId,
} from "./sessions-test-support.ts";

describe("requests", () => {
  const approval = (fields: Record<string, unknown> = {}) => ({
    kind: "approval",
    title: "Run a command",
    reason: null,
    subject: { kind: "command", command: "make" },
    choices: [
      { id: "yes", label: "Allow", allows: true },
      { id: "no", label: "Deny", allows: false },
    ],
    ...fields,
  });
  const questions = {
    kind: "question",
    questions: [
      {
        text: "Which one?",
        header: null,
        options: [
          { label: "first-option", description: null },
          { label: "second-option", description: null },
        ],
        multiple: false,
        written: true,
      },
      {
        text: "Which ones?",
        header: "Checks",
        options: [
          { label: "lint", description: null },
          { label: "tests", description: "The fast ones" },
        ],
        multiple: true,
        written: false,
      },
    ],
  };
  const allow = { kind: "approval", choice: "yes" } as const;

  async function asking(requests: Record<string, unknown>, options: { db?: DatabaseSync } = {}) {
    const context = setup(options);
    const id = await context.running();
    for (const [key, details] of Object.entries(requests)) {
      context.report({ type: "request", key, details: details as Record<string, unknown> });
    }
    const requestItems = () =>
      context.items(id).filter((item) => item.kind === "request") as Extract<
        KnownItem,
        { kind: "request" }
      >[];
    const requestId = (index = 0) => requestItems()[index]?.request as string;
    const data = () => context.directory.get("session", id)?.data;
    const answer = (request: string, answer: unknown) =>
      context.sessions.answer({ session: id, request, answer } as Parameters<
        Sessions["answer"]
      >[0]);
    return { ...context, id, requestItems, requestId, data, answer };
  }

  test("the time a turn and its command wait for an answer is not counted as work", async () => {
    const { report, clock, data, requestItems, answer, items, id } = await asking({});
    const started = clock.time;
    const add = (key: string, command: string) =>
      report({
        type: "item-added",
        key,
        content: { ...runningCommand, tool: { ...commandTool, command } },
      });
    const end = (key: string, command: string) =>
      report({
        type: "item-changed",
        key,
        content: { ...runningCommand, status: "done", tool: { ...commandTool, command } },
      });
    expect(data()?.workingSince).toBe(started);
    add("asks", "pnpm build");
    add("runs", "pnpm test");
    clock.advance(1000);
    const subject = { kind: "command", command: "pnpm build" };
    report({ type: "request", key: "r", details: { ...approval(), subject } });
    expect(data()).not.toHaveProperty("workingSince");
    clock.advance(60_000);
    answer(requestItems()[0]!.request, allow);
    expect(data()?.workingSince).toBe(started + 60_000);
    clock.advance(2000);
    const waited = () =>
      items(id).flatMap((item) => (item.kind === "tool" ? [item.waited ?? null] : []));
    expect(waited()).toEqual([60_000, null]);
    end("asks", "pnpm build");
    end("runs", "pnpm test");
    report({ type: "turn-ended", outcome: "done" });
    expect(data()).not.toHaveProperty("workingSince");
    expect(items(id).flatMap((item) => (item.kind === "tool" ? [item.duration] : []))).toEqual([
      3000, 63_000,
    ]);
    expect(waited()).toEqual([null, null]);
  });

  test("a request says what a yes allows beyond its command", async () => {
    const { report, requestItems } = await asking({ first: approval() });
    report({ type: "request", key: "r", details: approval(), more: "Uses the network" });
    const [first, second] = requestItems().map((item) => item.details);
    expect(first).not.toHaveProperty("more");
    expect(second).toMatchObject({ asks: "Run this command?", more: "Uses the network" });
  });

  test("a command stopped while it waits ran only until it asked", async () => {
    const { report, clock, items, id } = await asking({});
    report({ type: "item-added", key: "c", content: runningCommand });
    clock.advance(1000);
    report({
      type: "request",
      key: "r",
      details: { ...approval(), subject: { kind: "command", command: "another spelling" } },
    });
    clock.advance(9000);
    report({ type: "turn-ended", outcome: "interrupted" });
    expect(items(id).find((item) => item.kind === "tool")).toMatchObject({
      status: "cancelled",
      duration: 1000,
    });
  });

  test("a request is added open, and makes the session needs-you with its summary", async () => {
    const { id, requestItems, data, sessions, clock, logs, state } = await asking({
      r: approval(),
    });
    const [item] = requestItems();
    expect(item).toMatchObject({ kind: "request", details: approval(), outcome: "open" });
    expect(item?.request).toMatch(/^[A-Za-z0-9-]{1,64}$/);
    expect(item?.request).toHaveLength(36);
    expect(state(id)).toBe("needs-you");
    expect(data()?.request).toEqual({
      id: item?.request,
      kind: "approval",
      at: clock.time,
      seq: item?.seq,
    });
    const page = sessions.fetch({ session: id, before: (item?.seq ?? 0) + 1 });
    expect(page.items.at(-1)).toMatchObject({ kind: "request", request: item?.request });
    expect(logs).toContain(`Opened the approval ${item?.request} in session ${id}`);
  });

  test("an answer closes the request with the choice, sets working, and reaches the adapter after the reply", async () => {
    const { id, requestId, requestItems, answer, last, data, state, logs } = await asking({
      r: approval(),
    });
    const request = requestId();
    expect(answer(request, allow)).toEqual({});
    expect(last().answers).toEqual([]);
    expect(requestItems()[0]).toMatchObject({
      outcome: "answered",
      choice: { label: "Allow", allows: true },
    });
    expect(state(id)).toBe("working");
    expect(data()?.request).toBeNull();
    await tick();
    expect(last().answers).toEqual([{ key: "r", answer: allow }]);
    expect(logs).toContain(`Closed the approval ${request} in session ${id} as answered`);
    expect(logs.join("\n")).not.toMatch(/Allow|make|yes/);
  });

  test("a question is answered with its answers, or dismissed", async () => {
    const answered = await asking({ q: questions });
    const answers = [
      { chosen: ["first-option"], written: "and more" },
      { chosen: ["lint", "tests"], written: null },
    ];
    answered.answer(answered.requestId(), { kind: "question", answers });
    expect(answered.requestItems()[0]).toMatchObject({ outcome: "answered", answers });

    const dismissed = await asking({ q: questions });
    dismissed.answer(dismissed.requestId(), { kind: "question", answers: null });
    const [item] = dismissed.requestItems();
    expect(item).toMatchObject({ outcome: "dismissed" });
    expect(item).not.toHaveProperty("answers");
    expect(dismissed.state(dismissed.id)).toBe("working");
    await tick();
    expect(dismissed.last().answers).toEqual([
      { key: "q", answer: { kind: "question", answers: null } },
    ]);
  });

  test("a withdrawn request is cancelled, the adapter gets no answer, and the session works on", async () => {
    const { id, report, requestItems, requestId, answer, last, state, dropped } = await asking({
      r: approval(),
    });
    report({ type: "request-withdrawn", key: "r" });
    expect(requestItems()[0]).toMatchObject({ outcome: "cancelled" });
    expect(state(id)).toBe("working");
    expect(refusalOf(() => answer(requestId(), allow))).toMatchObject({
      code: "request_closed",
    });
    await tick();
    expect(last().answers).toEqual([]);
    expect(dropped(id)).toEqual([]);
  });

  test("requests answered in any order: the session's request names the oldest still open", async () => {
    const { id, requestId, answer, data, state } = await asking({ a: approval(), b: approval() });
    const [first, second] = [requestId(0), requestId(1)];
    expect(data()?.request?.id).toBe(first);
    answer(second, allow);
    expect(state(id)).toBe("needs-you");
    expect(data()?.request?.id).toBe(first);
    answer(first, allow);
    expect(state(id)).toBe("working");
    expect(data()?.request).toBeNull();
  });

  test.each([
    ["done", { type: "turn-ended", outcome: "done" }, "done"],
    ["exited", { type: "exited", code: 1, signal: null }, "error"],
  ] as const)(
    "a turn that ends %s cancels every open request in the settling's one commit",
    async (_, end, endState) => {
      const { id, report, requestItems, sessions, state, data } = await asking({
        a: approval(),
        b: questions,
      });
      const changes: TimelineItem[][] = [];
      sessions.subscribe({ session: id }, (change) => changes.push(change.items));
      report(end as AdapterEvent);
      expect(requestItems().map((item) => item.outcome)).toEqual(["cancelled", "cancelled"]);
      expect(state(id)).toBe(endState);
      expect(data()?.request).toBeNull();
      expect(changes).toHaveLength(1);
      expect(changes[0]?.filter((item) => item.kind === "request")).toHaveLength(2);
    },
  );

  test("a stop cancels the open requests at once, then interrupts, and a later answer is refused", async () => {
    const { id, sessions, report, requestItems, requestId, answer, last, state, directory } =
      await asking({ r: approval() });
    const states: string[] = [];
    directory.subscribe(undefined, (change) => {
      for (const entity of change.entities) {
        if (entity.kind === "session" && entity.id === id) states.push(entity.data.state);
      }
    });
    const stopping = sessions.stop({ session: id });
    expect(requestItems()[0]).toMatchObject({ outcome: "cancelled" });
    expect(states).toEqual(["working"]);
    expect(last().interrupts).toBe(1);
    report({ type: "turn-ended", outcome: "interrupted" });
    await stopping;
    expect(state(id)).toBe("stopped");
    expect(refusalOf(() => answer(requestId(), allow))).toMatchObject({
      code: "request_closed",
    });
    await tick();
    expect(last().answers).toEqual([]);
  });

  test("a request open when the server stops is cancelled at the next start, with an interrupted turn", async () => {
    const first = await asking({ r: approval() });
    const request = first.requestId();
    await first.sessions.close();
    expect(first.state(first.id)).toBe("needs-you");

    const next = setup({ db: first.db, clock: first.clock });
    expect(next.state(first.id)).toBe("stopped");
    expect(next.directory.get("session", first.id)?.data.request).toBeNull();
    const list = next.items(first.id);
    expect(list.find((item) => item.kind === "request")).toMatchObject({ outcome: "cancelled" });
    expect(list.at(-1)).toMatchObject({ kind: "turn-end", outcome: "interrupted" });
    expect(next.logs).toContain(
      `Closed the approval ${request} in session ${first.id} as cancelled`,
    );
  });

  test("a session waiting on a request counts as running: a send is busy, and the idle close waits", async () => {
    const { id, sessions, clock, last } = await asking({ r: approval() });
    expect(refusalOf(() => sessions.send({ session: id, text: "again" }))).toMatchObject({
      code: "session_busy",
    });
    clock.advance(idleCloseMs * 2);
    expect(last().closes).toBe(0);
  });

  describe("checking an answer", () => {
    test.each([["a choice the approval does not offer", { kind: "approval", choice: "maybe" }]])(
      "an approval refuses %s, and stays open",
      async (_, given) => {
        const { requestId, requestItems, answer, last } = await asking({ r: approval() });
        const refused = refusalOf(() =>
          answer(requestId(), given === allow ? { kind: "question", answers: null } : given),
        );
        expect(refused.code).toBe("invalid_params");
        expect(refused.message).not.toContain("maybe");
        expect(requestItems()[0]).toMatchObject({ outcome: "open" });
        await tick();
        expect(last().answers).toEqual([]);
      },
    );

    const fitting = [
      { chosen: ["first-option"], written: null },
      { chosen: ["lint"], written: null },
    ];
    test.each([
      [
        "a file where no writing is allowed",
        [fitting[0], { chosen: ["lint"], written: null, attachments: ["file"] }],
      ],
      ["too few entries", [fitting[0]]],
      ["a label not among its options", [{ chosen: ["secret-label"], written: null }, fitting[1]]],
      [
        "a written answer where none is allowed",
        [fitting[0], { chosen: [], written: "secret text" }],
      ],
    ])("a question refuses %s, without quoting it, and stays open", async (_, given) => {
      const { requestId, requestItems, answer, last } = await asking({ q: questions });
      const refused = refusalOf(() =>
        answer(requestId(), Array.isArray(given) ? { kind: "question", answers: given } : given),
      );
      expect(refused.code).toBe("invalid_params");
      expect(refused.message).not.toMatch(/secret|first-option|second-option|lint/);
      expect(requestItems()[0]).toMatchObject({ outcome: "open" });
      await tick();
      expect(last().answers).toEqual([]);
    });

    test.each([
      ["only a written answer", [{ chosen: [], written: "my own" }, fitting[1]]],
      [
        "several options where several are allowed",
        [fitting[0], { chosen: ["lint", "tests"], written: null }],
      ],
    ])("a question takes %s", async (_, given) => {
      const { requestId, requestItems, answer } = await asking({ q: questions });
      answer(requestId(), { kind: "question", answers: given });
      expect(requestItems()[0]).toMatchObject({ outcome: "answered", answers: given });
    });

    test("an unknown request, or one of another session, is not found; a closed one is request_closed", async () => {
      const first = await asking({ r: approval() });
      const other = first.sessions.start({ project: projectId, agent: "test" }).session.id;
      expect(
        refusalOf(() =>
          first.sessions.answer({ session: other, request: first.requestId(), answer: allow }),
        ),
      ).toMatchObject({ code: "not_found" });
      expect(refusalOf(() => first.answer("no-such-request", allow))).toMatchObject({
        code: "not_found",
      });
      const userItem = first.items(first.id)[0]?.id as string;
      expect(refusalOf(() => first.answer(userItem, allow))).toMatchObject({ code: "not_found" });
      first.answer(first.requestId(), allow);
      expect(refusalOf(() => first.answer(first.requestId(), allow))).toEqual({
        code: "request_closed",
        message: "The request is no longer open: it was answered, dismissed or cancelled",
      });
    });

    test("two answers in the same tick: one commits, the other is request_closed, and the adapter is called once", async () => {
      const { requestId, requestItems, answer, last } = await asking({ r: approval() });
      const request = requestId();
      const results = [
        () => answer(request, allow),
        () => answer(request, { kind: "approval", choice: "no" }),
      ].map((call) => {
        try {
          return call();
        } catch (error) {
          return (error as MethodError).code;
        }
      });
      expect(results).toEqual([{}, "request_closed"]);
      expect(requestItems()[0]).toMatchObject({ choice: { label: "Allow", allows: true } });
      await tick();
      expect(last().answers).toEqual([{ key: "r", answer: allow }]);
    });

    test("an answer is not handed to the agent when its process ended before the hand-off, nor to the next one", async () => {
      const { id, requestId, answer, report, opened, sessions } = await asking({ r: approval() });
      const asked = opened[0];
      answer(requestId(), allow);
      report({ type: "exited", code: 1, signal: null });
      await tick();
      expect(asked?.answers).toEqual([]);
      sessions.send({ session: id, text: "again" });
      await tick();
      expect(opened).toHaveLength(2);
      expect(opened.map((session) => session.answers)).toEqual([[], []]);
    });
  });

  test.each([
    { ended: "interrupted", turns: ["go", "Use the packages we have"] },
    { ended: "stopped", turns: ["go"] },
  ] as const)(
    "what to do instead of a denial that ends the turn waits for that end: $ended",
    async ({ ended, turns }) => {
      const { db, id, sessions, report, last, answer, requestId } = await asking({});
      report({ type: "request", key: "r", details: approval(), denyStops: true });
      const instead = "Use the packages we have";
      answer(requestId(), { kind: "approval", choice: "no", instead });
      await tick();
      expect(last().answers).toEqual([{ key: "r", answer: { kind: "approval", choice: "no" } }]);
      expect(last().turns).toEqual(["go"]);
      if (ended === "stopped") void sessions.stop({ session: id });
      report({ type: "turn-ended", outcome: "interrupted" });
      await tick();
      expect(last().turns).toEqual(turns);
      if (ended === "stopped") {
        const next = setup({ db });
        next.sessions.goOnAfterRestart();
        next.clock.advance(goOnAfterMs);
        await tick();
        expect(next.opened).toHaveLength(0);
      }
    },
  );

  test.each([false, true])(
    "two denials deliver both instructions in order once (restart %s)",
    async (restart) => {
      const first = await asking({});
      const { report, answer, requestId, last } = first;
      report({ type: "reference", reference: "conversation" });
      for (const key of ["child-a", "child-b"])
        report({ type: "request", key, details: approval(), denyStops: true });
      const instructions = ["Use the existing dependency", "Keep the tests"];
      instructions.forEach((instead, i) =>
        answer(requestId(i), { kind: "approval", choice: "no", instead }),
      );
      await tick();
      expect(last().answers).toHaveLength(2);
      const current = restart ? setup({ db: first.db }) : first;
      if (restart) {
        current.sessions.goOnAfterRestart();
        current.clock.advance(goOnAfterMs);
      } else report({ type: "turn-ended", outcome: "interrupted" });
      await tick();
      const expected = restart ? [] : ["go"];
      for (const text of instructions) {
        expected.push(text);
        expect(current.last().turns).toEqual(expected);
        current.report({ type: "turn-ended", outcome: "done" });
        await tick();
      }
      expect(current.last().turns).toEqual(expected);
    },
  );

  const replacement = "Use the packages we have";

  async function restartAfterDenial(
    child?: "available" | "at limit",
    instructions = [replacement],
  ) {
    const first = setup({ copies: true });
    const parent = child ? await first.running() : undefined;
    if (parent) first.report({ type: "reference", reference: "parent" });
    const start = {
      project: projectId,
      agent: "test",
      ...(parent && {
        [sender]: { session: parent, signal: new AbortController().signal, childStart: { parent } },
      }),
    };
    const { id } = first.sessions.start(start).session;
    first.sessions.send({ session: id, text: "go" });
    await tick();
    first.report({ type: "reference", reference: "conversation" });
    for (const instead of instructions) {
      first.report({ type: "request", key: instead, details: approval(), denyStops: true });
      first.sessions.answer({
        session: id,
        request: first.directory.get("session", id)!.data.request!.id,
        answer: { kind: "approval", choice: "no", instead },
      });
      await tick();
    }
    const next = setup({ db: first.db, copies: true });
    if (parent && child === "at limit") {
      for (let i = 0; i < defaultSubagentSettings.subagentsRunning; i++)
        next.sessions.conversation().reserveChild(parent, new AbortController().signal);
    }
    next.sessions.goOnAfterRestart();
    return { ...next, id, parent };
  }

  test("a restart delivers a denial's instructions to the child that asked", async () => {
    const next = await restartAfterDenial("available");
    next.clock.advance(goOnAfterMs);
    await tick();
    expect(next.opened.find((agent) => agent.options.sessionId === next.id)?.turns).toEqual([
      replacement,
    ]);
    const parent = next.opened.find((agent) => agent.options.sessionId === next.parent);
    expect(parent?.turns).toHaveLength(1);
    expect(parent!.turns[0]).not.toContain(next.id);
  });

  test("both child instructions resume without a failure report to the parent", async () => {
    const instructions = [replacement, "Run tests"];
    const next = await restartAfterDenial("available", instructions);
    next.clock.advance(goOnAfterMs);
    await tick();
    const child = next.opened.find((agent) => agent.options.sessionId === next.id)!;
    expect(child.turns).toEqual([replacement]);
    expect(next.sessions.queue({ session: next.parent! }).entries).toEqual([]);
  });

  test("the parent hears when the child cannot resume at the running limit", async () => {
    const next = await restartAfterDenial("at limit");
    next.clock.advance(goOnAfterMs);
    await tick();
    expect(next.opened.some((agent) => agent.options.sessionId === next.id)).toBe(false);
    expect(next.sessions.queue({ session: next.parent! }).entries).toMatchObject([
      { text: expect.stringContaining(next.id) },
    ]);
  });

  test("send now cannot overtake a denial during restart", async () => {
    const next = await restartAfterDenial();
    const session = next.id;
    next.sessions.send({ session, text: "Then run tests" });
    const entry = next.sessions.queue({ session }).entries[0]!.id;
    expect(refusalOf(() => next.sessions.sendQueued({ session, entry })).code).toBe("session_busy");
    expect(next.sessions.queue({ session }).entries).toMatchObject([{ id: entry }]);
    next.clock.advance(goOnAfterMs);
    await tick();
    expect(next.last().turns).toEqual([replacement]);
  });

  test("a message during restart waits behind the denial's own message", async () => {
    const next = await restartAfterDenial();
    const session = next.id;
    next.sessions.send({ session, text: "Then run tests" });
    next.clock.advance(goOnAfterMs);
    await tick();
    expect(next.last().turns).toEqual([replacement]);
    expect(next.sessions.queue({ session }).entries).toMatchObject([{ text: "Then run tests" }]);
    next.report({ type: "turn-ended", outcome: "done" });
    await tick();
    expect(next.last().turns).toEqual([replacement, "Then run tests"]);
    expect(next.items(session).filter((item) => item.kind === "user")).toMatchObject([
      { text: "go" },
      { text: replacement },
      { text: "Then run tests" },
    ]);
  });

  test("a message that replaces the denied turn during restart drops what to do instead", async () => {
    const next = await restartAfterDenial();
    const session = next.id;
    const replaces = next.items(session).find((item) => item.kind === "user")!.id;
    await next.sessions.send({ session, text: "Start over", replaces }).pending;
    await tick();
    expect(next.last().turns).toEqual([expect.stringMatching(/Start over$/)]);
    expect(next.last().turns[0]).not.toContain(replacement);
    next.clock.advance(goOnAfterMs);
    next.report({ type: "turn-ended", outcome: "done" });
    await tick();
    expect(next.last().turns).toHaveLength(1);
    expect(next.items(session).filter((item) => item.kind === "user")).toMatchObject([
      { text: "Start over" },
    ]);
  });

  test("a restart after a denial delivers what to do instead once", async () => {
    const next = await restartAfterDenial();
    const { db, id } = next;
    next.clock.advance(goOnAfterMs);
    await tick();
    expect(next.last().turns).toEqual([replacement]);
    next.report({ type: "turn-ended", outcome: "done" });
    await tick();
    expect(next.last().turns).toEqual([replacement]);
    const again = setup({ db });
    again.sessions.goOnAfterRestart();
    again.clock.advance(goOnAfterMs);
    await tick();
    expect(again.opened).toHaveLength(0);
    expect(again.items(id).filter((item) => item.kind === "user")).toMatchObject([
      { text: "go" },
      { text: replacement },
    ]);
  });

  describe("requests the server drops", () => {
    test.each([
      [
        "details that fail the schema",
        [{ type: "request", key: "r", details: { kind: "secret" } }],
      ],
      [
        "a key of 1,025 characters",
        [{ type: "request", key: "k".repeat(1025), details: approval() }],
      ],
      [
        "a key already used",
        [
          { type: "request", key: "r", details: approval() },
          { type: "request", key: "r", details: approval() },
        ],
      ],
    ])("a request with %s is dropped, logged, and fails the turn", async (_, events) => {
      const { running, report, items, state, last, dropped, logs } = setup();
      const id = await running();
      for (const event of events) report(event as AdapterEvent);
      const requests = items(id).filter((item) => item.kind === "request");
      expect(
        requests.every((item) => item.kind === "request" && item.outcome === "cancelled"),
      ).toBe(true);
      expect(requests.length).toBe(events.length - 1);
      expect(dropped(id)).toHaveLength(1);
      expect(last().interrupts).toBe(1);
      expect(last().closes).toBe(1);
      expect(state(id)).toBe("error");
      expect(items(id).at(-1)).toMatchObject({
        kind: "turn-end",
        outcome: "failed",
        error: "The agent asked something the server could not show",
      });
      expect(logs.join("\n")).not.toContain("Choice");
    });

    test("a key of 1,024 characters is taken", async () => {
      const { requestItems } = await asking({ ["k".repeat(1024)]: approval() });
      expect(requestItems()).toHaveLength(1);
    });

    test("the agent of a failed turn is closed, so what it reports late never reaches the next turn", async () => {
      const { running, report, opened, sessions, state, items } = setup();
      const id = await running();
      report({ type: "request", key: "r", details: { kind: "secret" } });
      expect(state(id)).toBe("error");
      const failed = opened[0];
      sessions.send({ session: id, text: "again" });
      await tick();
      expect(opened).toHaveLength(2);
      failed?.options.report({ type: "turn-ended", outcome: "interrupted" });
      expect(state(id)).toBe("working");
      expect(items(id).at(-1)).toMatchObject({ kind: "user", text: "again" });
    });

    test("a request while the turn stops is dropped, and the turn ends stopped", async () => {
      const { running, report, sessions, items, state, dropped, last } = setup();
      const id = await running();
      const stopping = sessions.stop({ session: id });
      report({ type: "request", key: "r", details: approval() });
      report({ type: "request", key: "r2", details: { kind: "secret" } });
      expect(items(id).some((item) => item.kind === "request")).toBe(false);
      expect(state(id)).toBe("working");
      expect(dropped(id)).toEqual([
        `Dropped an event of session ${id}: a request while the turn stops`,
        `Dropped an event of session ${id}: a request while the turn stops`,
      ]);
      report({ type: "turn-ended", outcome: "interrupted" });
      await stopping;
      expect(state(id)).toBe("stopped");
      expect(last().closes).toBe(0);
    });

    test("a 17th open request is not shown: the turn fails and its 16 requests are cancelled", async () => {
      const { running, report, items, state, last } = setup();
      const id = await running();
      for (let index = 1; index <= 17; index++) {
        report({ type: "request", key: `r${index}`, details: approval() });
        if (index === 16) expect(state(id)).toBe("needs-you");
      }
      const requests = items(id).filter((item) => item.kind === "request");
      expect(requests).toHaveLength(16);
      expect(
        requests.every((item) => item.kind === "request" && item.outcome === "cancelled"),
      ).toBe(true);
      expect(last().interrupts).toBe(1);
      expect(state(id)).toBe("error");
      expect(items(id).at(-1)).toMatchObject({
        kind: "turn-end",
        outcome: "failed",
        error: "The agent asked for more than 16 answers at once",
      });
    });
  });

  describe("database errors", () => {
    test("a request whose commit fails is escalated, and the turn fails as for a request nobody can see", async () => {
      const { running, report, items, state, last, failed, db } = setup();
      const id = await running();
      db.exec(
        `CREATE TEMP TRIGGER refuse BEFORE INSERT ON timeline_items WHEN NEW.body LIKE '%"kind":"request"%' BEGIN SELECT RAISE(ABORT, 'refused'); END`,
      );
      report({ type: "request", key: "r", details: approval() });
      expect(failed).toHaveLength(1);
      expect(last().interrupts).toBe(1);
      expect(state(id)).toBe("error");
      expect(items(id).some((item) => item.kind === "request")).toBe(false);
      expect(items(id).at(-1)).toMatchObject({
        outcome: "failed",
        error: "The agent asked something the server could not show",
      });
    });

    test("an answer whose commit fails is escalated and thrown, the request stays open, and the adapter gets nothing", async () => {
      const { id, requestId, requestItems, answer, failed, db, state, last } = await asking({
        r: approval(),
      });
      db.exec(
        "CREATE TEMP TRIGGER refuse BEFORE UPDATE ON timeline_items BEGIN SELECT RAISE(ABORT, 'refused'); END",
      );
      expect(() => answer(requestId(), allow)).toThrow("refused");
      expect(failed).toHaveLength(1);
      expect(state(id)).toBe("needs-you");
      db.exec("DROP TRIGGER refuse");
      expect(requestItems()[0]).toMatchObject({ outcome: "open" });
      await tick();
      expect(last().answers).toEqual([]);
    });
  });
});
