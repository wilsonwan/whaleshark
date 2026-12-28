import { randomUUID } from "node:crypto";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi, onTestFinished } from "vite-plus/test";
import { questions } from "../fake-scripts.ts";
import { MethodError } from "../method-error.ts";
import { SessionStore } from "../session-store.ts";
import { agentClosedText, cancelledText, endCalls } from "./calls.ts";
import { catalogueOf } from "./find-tools.ts";
import { firstTools } from "./first-tools.ts";
import { tick } from "./test-secrets.ts";
import { project, setup } from "./test-session-tools.ts";

const catalogue = catalogueOf(firstTools());
const done = { type: "turn-ended", outcome: "done" } as const;
const input = { text: "go" };
const refusal = (code: string) => ({ error: expect.stringMatching(new RegExp("^" + code + ": ")) });
const high = { error: "not_allowed: This session has a higher permission mode than yours" };
const answers = [
  { chosen: ["pnpm"], written: null },
  { chosen: ["Lint", "Tests"], written: null },
];
const mutations = [
  ["session_send", input],
  ["session_stop", {}],
  ["session_update", { title: "Next" }],
  ["session_set_model", { model: null }],
  ["session_answer", { request: "a", answers: null }],
  ["session_unqueue", { entry: "a" }],
] as const;
type Scene = ReturnType<typeof setup>;

function barrier() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { resolve, promise };
}

function another({ sessions }: Scene) {
  return sessions.start({ project, agent: "test", mode: "accept-edits" }).session.id;
}

function files(options: Parameters<typeof setup>[0] = {}) {
  const root = mkdtempSync(join(tmpdir(), "ws-act-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const dataDir = join(root, "data");
  mkdirSync(dataDir, { mode: 0o700 });
  const path = join(root, "notes");
  writeFileSync(path, "Notes");
  return {
    ...setup({ ...options, dataDir }),
    root,
    dataDir,
    path,
    attached: { ...input, attachments: [path] },
  };
}

function ask(h: Scene, key: string, personOnly?: true) {
  h.agent.report({ type: "request", key, details: { kind: "question", questions }, personOnly });
}

function queued(h: Scene, session: string) {
  return h.sessions.queue({ session }).entries;
}

function stored(h: Scene, session: string) {
  return new SessionStore(h.db).queue(session);
}

function items(h: Scene, session: string) {
  return h.sessions.fetch({ session }).items;
}

test.each(mutations)(
  "%s refuses a higher target and a caller or target switching mode",
  async (name, args) => {
    const h = setup();
    const session = h.start();
    const act = () => h.call(name, { session, ...args });
    expect(await act()).toEqual(high);
    expect(h.logs.filter((line) => line.includes(name))).toEqual([
      expect.stringContaining(session),
    ]);
    await h.sessions.setMode({ session, mode: "accept-edits" });
    h.agent.manual.switches = true;
    for (const id of [session, h.caller]) {
      h.sessions.send({ session: id, ...input });
      await tick();
      const pending = h.sessions.setMode({ session: id, mode: "ask" });
      expect(await act()).toEqual(refusal("session_busy"));
      h.agent.pending.at(-1)!.settle({ outcome: "switched" });
      await pending;
    }
    expect(h.data(session).title).not.toBe("Next");
    expect(queued(h, session)).toEqual([]);
  },
);

test("only the read joins the pre-allowed tools and no input carries internal fields", () => {
  expect(catalogue.preAllowed).toContain("session_queue");
  for (const [name, args] of [...mutations, ["session_queue", {}] as const]) {
    if (name !== "session_queue") expect(catalogue.preAllowed).not.toContain(name);
    const valid = (fields: object) =>
      catalogue.entries
        .get(name)!
        .input.safeParse({ session: "🐋".repeat(200), ...args, ...fields }).success;
    expect(valid({})).toBe(true);
    for (const key of [
      "caller",
      "sender",
      "from",
      "answeredBy",
      "hops",
      "ceiling",
      "mode",
      "startedBy",
    ])
      expect(valid({ [key]: "x" })).toBe(false);
    expect(valid({ session: "" })).toBe(false);
    expect(valid({ session: "🐋".repeat(201) })).toBe(false);
  }
  const valid = (name: string, fields: object) =>
    catalogue.entries.get("session_" + name)!.input.safeParse({ session: "s", ...fields }).success;
  for (const [name, fields] of [
    ["send", { text: "🐋".repeat(20_000), attachments: Array(10).fill("/a") }],
    ["send", { text: "", attachments: ["/a"] }],
    ["update", { title: " ".repeat(900) + "🐋".repeat(100), snoozeMinutes: 527040 }],
    ["set_model", { model: "x".repeat(100), thinkingLevel: "x".repeat(32) }],
    ["unqueue", { entry: "x".repeat(64) }],
    ["queue", { offset: 20 }],
    [
      "answer",
      {
        request: "x".repeat(64),
        answers: Array(8).fill({
          chosen: Array(16).fill("🐋".repeat(200)),
          written: "🐋".repeat(10_000),
        }),
      },
    ],
  ] as const)
    expect(valid(name, fields)).toBe(true);
  for (const [name, fields] of [
    ["send", { text: " " }],
    ["send", { text: "x".repeat(20001) }],
    ["send", { ...input, attachments: [] }],
    ["send", { ...input, attachments: Array(11).fill("/a") }],
    ["send", { ...input, delivery: "later" }],
    ["queue", { offset: 21 }],
    ["queue", { offset: -1 }],
    ["update", { title: " ".repeat(1000) + "x" }],
    ["update", { snoozeMinutes: -1 }],
    ["update", { snoozeMinutes: 527041 }],
    ["update", { snoozeMinutes: 0.5 }],
    ["set_model", { model: "x".repeat(101) }],
    ["set_model", { model: "x", thinkingLevel: "x".repeat(33) }],
    ["unqueue", { entry: "a_b" }],
    ["unqueue", { entry: "x".repeat(65) }],
    ["answer", { request: "a_b", answers: null }],
    ["answer", { request: "a".repeat(65), answers: null }],
    ...[
      [],
      Array(9).fill(answers[0]),
      ...[
        { ...answers[0], extra: true },
        { chosen: Array(17).fill("a"), written: null },
        { chosen: ["x".repeat(201)], written: null },
        { chosen: [], written: "x".repeat(10001) },
        { chosen: [], written: "" },
      ].map((a) => [a]),
    ].map((answers) => ["answer", { request: "r", answers }] as const),
  ] as const)
    expect(valid(name, fields)).toBe(false);
});

test("self actions and the unrestricted queue read", async () => {
  const h = setup();
  const session = h.caller;
  expect(await h.call("session_send", { session, ...input })).toEqual(refusal("invalid_input"));
  expect(await h.call("session_stop", { session })).toEqual(refusal("invalid_input"));
  expect(await h.call("session_update", { session, archived: true })).toEqual(
    refusal("session_busy"),
  );
  expect(await h.call("session_update", { session })).toEqual(refusal("invalid_input"));
  expect(await h.result("session_update", { session, pinned: true })).toEqual({
    applied: ["pinned"],
  });
  h.sessions.send({ session, ...input });
  h.sessions.send({ session, ...input, delivery: "queue" });
  const { id } = queued(h, session)[0]!;
  expect(await h.call("session_unqueue", { session, entry: id })).toEqual(refusal("not_allowed"));
  expect(await h.result("session_queue", { session })).toMatchObject({ entries: [{ id }] });
  expect(await h.result("session_queue", { session: h.start() })).toEqual({
    entries: [],
    next: null,
  });
  await tick();
  expect(await h.result("session_set_model", { session, model: null })).toEqual({
    model: null,
    thinkingLevel: null,
  });
  expect(h.agent.last().modelSwitches).toEqual([{ model: null, thinkingLevel: null }]);
  ask(h, "self");
  expect(
    await h.call("session_answer", {
      session,
      request: h.data(session).request!.id,
      answers: null,
    }),
  ).toEqual({ error: "not_allowed: You cannot answer your own question" });
});

test.each(["start", "queue", "steer"])(
  "%s starts an idle session even in a hold and leaves read and snooze to the person",
  async (delivery) => {
    const h = setup();
    const session = another(h);
    const until = h.clock.now() + 60_000;
    h.sessions.markUnread({ session });
    h.sessions.snooze({ session, until });
    h.sessions.setHold(session, { reason: "check", until });
    expect(await h.result("session_send", { session, ...input, delivery })).toEqual({
      delivery: "started",
    });
    expect(h.data(session)).toMatchObject({ state: "working", unread: true, snoozedUntil: until });
    expect(items(h, session)[0]).toMatchObject({ from: { session: h.caller } });
    expect(await h.call("session_send", { session, ...input, delivery: "start" })).toEqual(
      refusal("session_busy"),
    );
    expect(await h.result("session_send", { session, ...input })).toMatchObject({
      delivery: "queued",
    });
    expect(h.data(session)).toMatchObject({ unread: true, snoozedUntil: until });
    h.sessions.send({ session, ...input, delivery: "queue" });
    expect(h.data(session)).toMatchObject({ unread: false, snoozedUntil: null });
    await tick();
    h.agent.report(done);
    expect(items(h, session)[1]).toMatchObject({ from: { session: h.caller } });
    expect(queued(h, session)[0]).not.toHaveProperty("from");
    expect(h.sessions.conversation().starts.size).toBe(0);
  },
);

test("updates in order, wakes, reports partial failures safely, and respects reservations on unarchive", async () => {
  const h = files({ limit: 3 });
  const session = another(h);
  const update = (args: object) => h.result("session_update", { session, ...args });
  expect(await update({ title: "  Title  ", pinned: true, snoozeMinutes: 527040 })).toEqual({
    applied: ["title", "pinned", "snoozeMinutes"],
  });
  expect(h.data(session)).toMatchObject({
    title: "Title",
    pinnedAt: h.clock.now(),
    snoozedUntil: h.clock.now() + 527040 * 60_000,
  });
  expect(await update({ snoozeMinutes: "manual" })).toEqual({ applied: ["snoozeMinutes"] });
  expect(await h.result("session_list", {})).toMatchObject({
    sessions: expect.arrayContaining([
      expect.objectContaining({ id: session, snoozedUntil: "manual" }),
    ]),
  });
  await update({ snoozeMinutes: 0 });
  expect(h.data(session).snoozedUntil).toBeNull();
  expect(await update({ pinned: true, archived: true })).toEqual({
    applied: ["pinned", "archived"],
  });
  expect(h.data(session)).toMatchObject({ pinnedAt: null, archivedAt: h.clock.now() });
  expect(await update({ title: "Still archived", pinned: true, archived: false })).toMatchObject({
    applied: ["title"],
    code: "session_archived",
  });
  h.start();
  const release = h.sessions.reserve();
  for (const [tool, args] of [
    ["session_start", h.attached],
    ["session_send", { session, ...h.attached }],
    ["session_update", { session, archived: false }],
  ] as const) {
    expect(await h.call(tool, args)).toEqual(refusal("too_many_sessions"));
    expect(h.logs.filter((line) => line.includes(tool)).at(-1)).toContain("3 sessions");
  }
  release();
  h.sessions.markUnread({ session });
  expect(await h.result("session_send", { session, ...h.attached })).toMatchObject({
    delivery: "started",
  });
  expect(h.data(session)).toMatchObject({
    archivedAt: null,
    unread: true,
    title: "Still archived",
  });
  expect(await update({ pinned: true, archived: true })).toMatchObject({
    applied: ["pinned"],
    code: "session_busy",
  });
  const hostile = randomUUID();
  vi.spyOn(h.sessions, "pin").mockImplementationOnce(() => {
    throw new MethodError("invalid_params", hostile);
  });
  const partial = await update({ title: hostile, pinned: true, snoozeMinutes: 1 });
  expect(partial).toMatchObject({ applied: ["title"], code: "invalid_input" });
  expect(JSON.stringify([partial, h.logs])).not.toContain(hostile);
  expect(h.logs.at(-1)).toContain("invalid_input");
});

test("cancellation between update steps keeps only the committed title", async () => {
  const h = setup();
  const controller = new AbortController();
  const rename = h.sessions.rename.bind(h.sessions);
  vi.spyOn(h.sessions, "rename").mockImplementationOnce((params) => {
    const result = rename(params);
    controller.abort();
    return result;
  });
  expect(
    await h.call(
      "session_update",
      { session: h.caller, title: "Kept", pinned: true },
      h.caller,
      controller.signal,
    ),
  ).toEqual({ error: cancelledText });
  expect(h.data(h.caller)).toMatchObject({ title: "Kept", pinnedAt: null });
});

test("stop waits for the interrupt, cancels open questions, ends a hold and succeeds idle", async () => {
  const h = setup();
  const session = another(h);
  const stop = () => h.result("session_stop", { session });
  expect(await stop()).toEqual({ state: "idle" });
  h.sessions.send({ session, ...input });
  await tick();
  ask(h, "q");
  const stopping = stop();
  await tick();
  expect(h.agent.last().interrupts).toBe(1);
  expect(h.agent.last().answers).toEqual([]);
  expect(items(h, session).at(-1)).toMatchObject({ outcome: "cancelled" });
  h.clock.advance(4999);
  expect(h.agent.last().closes).toBe(0);
  h.clock.advance(1);
  expect(await stopping).toEqual({ state: "stopped" });
  h.sessions.setHold(session, { reason: "work", until: h.clock.now() + 60_000 });
  expect(await h.call("session_update", { session, archived: true })).toEqual(
    refusal("session_busy"),
  );
  expect(await stop()).toEqual({ state: "stopped" });
  expect(h.data(session).hold).toBeNull();
});

test("model checks, refusal, concurrency and timeout preserve the stored choice", async () => {
  const h = setup();
  const session = another(h);
  const choose = (model: string | null, thinkingLevel?: string) =>
    h.call("session_set_model", { session, model, thinkingLevel });
  expect(await choose(null, "low")).toEqual(refusal("invalid_input"));
  expect(await choose("unavailable")).toEqual(refusal("model_unavailable"));
  expect(
    await h.result("session_set_model", { session, model: "large", thinkingLevel: "low" }),
  ).toEqual({ model: "large", thinkingLevel: "low" });
  h.sessions.send({ session, ...input });
  await tick();
  h.agent.manual.modelSwitches = true;
  const refused = choose("small");
  await tick();
  expect(await choose(null)).toEqual(refusal("session_busy"));
  const hostile = randomUUID();
  h.agent.pendingModels[0]!.settle({ outcome: "refused", text: hostile });
  const failure = await refused;
  expect(failure).toEqual(refusal("model_unavailable"));
  expect(JSON.stringify([failure, h.logs])).not.toContain(hostile);
  const timeout = choose(null);
  await tick();
  h.clock.advance(10_000);
  expect(await timeout).toEqual(refusal("timed_out"));
  h.agent.pendingModels[1]!.settle({ outcome: "switched" });
  await tick();
  expect(h.agent.last().closes).toBe(1);
  expect(h.data(session)).toMatchObject({ model: "large", thinkingLevel: "low" });
});

test.each(["cancel", "revoke", "mode", "timeout"])(
  "%s during model listing prevents any switch or commit",
  async (reason) => {
    const h = setup();
    const session = another(h);
    h.sessions.send({ session, ...input });
    const controller = new AbortController();
    const listing = barrier();
    h.agent.listing.hold = listing.promise;
    const pending = h.call(
      "session_set_model",
      { session, model: "large" },
      h.caller,
      controller.signal,
    );
    await tick();
    expect(h.agent.listings).toHaveLength(1);
    if (reason === "cancel") controller.abort();
    if (reason === "revoke") endCalls(h.grant(h.caller), agentClosedText);
    if (reason === "mode") await h.sessions.setMode({ session: h.caller, mode: "ask" });
    if (reason === "timeout") h.clock.advance(30_000);
    listing.resolve();
    expect(await pending).toEqual(
      reason === "mode"
        ? high
        : reason === "timeout"
          ? refusal("timed_out")
          : { error: reason === "cancel" ? cancelledText : agentClosedText },
    );
    await tick();
    expect(h.agent.last().modelSwitches).toEqual([]);
    expect(h.data(session).model).toBeNull();
  },
);

test("a cancelled model switch closes a late success", async () => {
  const h = setup();
  const session = another(h);
  h.sessions.send({ session, ...input });
  h.agent.manual.modelSwitches = true;
  const controller = new AbortController();
  const pending = h.call(
    "session_set_model",
    { session, model: "small" },
    h.caller,
    controller.signal,
  );
  await tick();
  controller.abort();
  expect(await pending).toEqual({ error: cancelledText });
  h.agent.pendingModels[0]!.settle({ outcome: "switched" });
  await tick();
  expect(h.agent.last().closes).toBe(1);
  expect(h.data(session).model).toBeNull();
});

test("a mode switch remains uncertain past timeout until its agent reports", async () => {
  const h = setup();
  const session = another(h);
  h.sessions.send({ session, ...input });
  await tick();
  h.agent.manual.switches = true;
  const changing = h.sessions.setMode({ session, mode: "full-access" });
  h.clock.advance(10_000);
  await expect(changing).rejects.toMatchObject({ code: "timed_out" });
  expect(await h.call("session_send", { session, ...input })).toEqual(refusal("session_busy"));
  h.agent.pending[0]!.settle({ outcome: "failed", text: "No" });
  await tick();
  expect(await h.result("session_send", { session, ...input })).toMatchObject({
    delivery: "queued",
  });
});

test("only ordinary questions from a direct child can be answered or dismissed, in request order", async () => {
  const h = setup();
  const session = (await h.launch()).session.id;
  await tick();
  ask(h, "ordinary");
  ask(h, "marked", true);
  const open = items(h, session);
  const [ordinary, marked] = open.slice(1).map(({ id }) => id);
  const answer = (request: string, choice: unknown, caller = h.caller) =>
    h.call("session_answer", { session, request, answers: choice }, caller);
  for (const choice of [answers, null]) {
    for (const caller of [h.caller, session]) {
      expect(await answer(marked!, choice, caller)).toEqual({
        error: "not_allowed: Only a person can answer this question",
      });
    }
  }
  expect(await answer("missing", answers)).toEqual(refusal("not_found"));
  expect(await answer(ordinary!, answers, another(h))).toEqual({
    error: "not_allowed: You may answer questions only from sessions you started",
  });
  for (const bad of [[], ["unknown"], ["npm", "pnpm"], ["npm", "npm"]]) {
    expect(await answer(ordinary!, [{ chosen: bad, written: null }, answers[1]])).toEqual(
      refusal("invalid_input"),
    );
  }
  expect(await answer(ordinary!, [answers[0], { chosen: [], written: "no" }])).toEqual(
    refusal("invalid_input"),
  );
  expect(items(h, session)).toEqual(open);
  expect(h.agent.last().answers).toEqual([]);
  h.sessions.markRead({ session });
  expect(await h.result("session_answer", { session, request: ordinary, answers })).toEqual({
    outcome: "answered",
  });
  expect(h.data(session)).toMatchObject({ unread: false, request: { id: marked } });
  expect(() =>
    h.sessions.answer({ session, request: ordinary!, answer: { kind: "question", answers: null } }),
  ).toThrow(expect.objectContaining({ code: "request_closed" }));
  h.sessions.answer({ session, request: marked!, answer: { kind: "question", answers } });
  expect(await answer(marked!, null)).toEqual(refusal("request_closed"));
  expect(agentOf(h, session).answers.map(({ key }) => key)).toEqual(["ordinary", "marked"]);
  expect(items(h, session)[1]).toMatchObject({
    outcome: "answered",
    answeredBy: { session: h.caller },
    answers,
  });
  expect(items(h, session)[2]).not.toHaveProperty("answeredBy");
  const child = (await h.launch({}, session)).session.id;
  await tick();
  ask(h, "grandchild");
  const params = { session: child, request: h.data(child).request!.id, answers: null };
  expect(await h.call("session_answer", params)).toEqual(refusal("not_allowed"));
  expect(await h.result("session_answer", params, session)).toEqual({ outcome: "dismissed" });
  expect(items(h, child).at(-1)).toMatchObject({ outcome: "dismissed", answeredBy: { session } });
});

test.each(["approval", "secret", "trust"])(
  "even a direct child needs a person for %s",
  async (kind) => {
    const h = setup();
    const session = (await h.launch({ project: kind === "trust" ? "other" : project })).session.id;
    await tick();
    if (kind === "approval")
      h.agent.report({
        type: "request",
        key: "approval",
        details: {
          kind,
          title: "Run",
          reason: null,
          subject: { kind: "command", command: "check" },
          choices: [
            { id: "yes", label: "Yes", allows: true },
            { id: "no", label: "No", allows: false },
          ],
        },
      });
    if (kind === "secret")
      void h.sessions.askForSecret(
        session,
        { label: "Test", reason: null },
        new AbortController().signal,
      );
    await vi.waitFor(() => expect(h.data(session).request?.kind).toBe(kind));
    const request = h.data(session).request!;
    for (const value of [answers, null])
      expect(
        await h.call("session_answer", { session, request: request.id, answers: value }),
      ).toEqual({
        error: "not_allowed: Only a person answers approvals, secrets and trust questions",
      });
    h.peer.request(h.peer.sent.length, "settings.update", { agentAnswerScope: "any" });
    await tick();
    expect(h.peer.sent.at(-1)).toMatchObject({ result: {} });
    for (const value of [answers, null])
      expect(
        await h.call("session_answer", { session, request: request.id, answers: value }),
      ).toEqual(refusal("not_allowed"));
    expect(h.data(session).request).toEqual(request);
    expect(items(h, session).at(-1)).toMatchObject({ outcome: "open" });
  },
);

test("a steer retains its sender on receipt and cannot be unqueued by anyone while sent", async () => {
  const h = files();
  const session = another(h);
  h.sessions.send({ session, ...input });
  await tick();
  const steer = () =>
    h.result<{ entry: string }>("session_send", { session, ...h.attached, delivery: "steer" });
  const { entry } = await steer();
  expect(h.agent.last().steers).toEqual([{ key: entry, text: "go" }]);
  const remove = () => h.call("session_unqueue", { session, entry });
  expect(await remove()).toEqual(refusal("already_sent"));
  expect(await h.call("session_unqueue", { session, entry }, another(h))).toEqual(
    refusal("not_allowed"),
  );
  h.agent.report({ type: "message-pending", key: entry, pending: true });
  expect(await remove()).toEqual(refusal("already_sent"));
  expect(await h.result("session_queue", { session })).toMatchObject({
    entries: [{ id: entry, kind: "steer", from: { session: h.caller }, attachmentCount: 1 }],
  });
  h.agent.report({ type: "message-taken", key: entry });
  expect(await remove()).toEqual(refusal("not_found"));
  expect(items(h, session).at(-1)).toMatchObject({
    kind: "user",
    from: { session: h.caller },
    attachments: [{ name: "notes" }],
  });
  expect(h.db.prepare("SELECT state FROM attachments").all()).toEqual([{ state: "sent" }]);
  const queuedEntry = await h.result<{ entry: string }>("session_send", { session, ...h.attached });
  expect(await h.result("session_unqueue", { session, entry: queuedEntry.entry })).toEqual({});
  expect(h.db.prepare("SELECT state FROM attachments ORDER BY state").all()).toEqual([
    { state: "pending" },
    { state: "sent" },
  ]);
  Object.assign(h.agent.adapter.capabilities, { steer: false });
  expect(await h.call("session_send", { session, ...input, delivery: "steer" })).toEqual(
    refusal("unsupported"),
  );
});

test.each(["settle", "crash"])(
  "%s returns ordinary steers but keeps pending ones held with their attachments",
  async (end) => {
    const h = files();
    const session = another(h);
    h.sessions.send({ session, ...input });
    await tick();
    for (const text of ["hold", "return"]) {
      const { entry } = await h.result<{ entry: string }>("session_send", {
        session,
        ...h.attached,
        text,
        delivery: "steer",
      });
      h.agent.report({ type: "message-pending", key: entry, pending: true });
      if (text === "return")
        h.agent.report({ type: "message-pending", key: entry, pending: false });
    }
    expect(stored(h, session).map((e) => e.kind)).toEqual(["pending", "steer"]);
    const after = end === "crash" ? setup({ db: h.db, dataDir: h.dataDir }) : h;
    if (end === "crash") {
      expect(queued(after, session).map((e) => e.kind)).toEqual(["follow-up", "follow-up"]);
      after.sessions.send({ session, ...input });
      await tick();
    }
    after.agent.report(done);
    await tick();
    expect(after.agent.last().turns).toEqual([
      end === "crash"
        ? expect.stringMatching(/^\[From Whaleshark.*reached you:\n\ngo\n\ngo$/s)
        : "go",
      "return",
    ]);
    expect(items(after, session).at(-1)).toMatchObject({
      kind: "user",
      text: "return",
      from: { session: h.caller },
    });
    after.agent.report(done);
    after.sessions.send({ session, text: "person" });
    await tick();
    after.agent.report(done);
    expect(after.data(session).state).toBe("done");
    expect(stored(after, session)).toMatchObject([
      { kind: "held", origin: { session: h.caller, hops: 1 } },
    ]);
    const [entry] = queued(after, session);
    expect(entry).toMatchObject({
      text: "hold",
      kind: "follow-up",
      from: { session: h.caller },
      attachments: [{ name: "notes" }],
    });
    expect(await after.result("session_unqueue", { session, entry: entry!.id }, h.caller)).toEqual(
      {},
    );
    expect(after.db.prepare("SELECT state FROM attachments ORDER BY state").all()).toEqual([
      { state: "pending" },
      { state: "sent" },
    ]);
  },
);

test.each(["sender", "ceiling", "deferred steer", "switching"])(
  "delivery checks the %s and skips held messages",
  async (change) => {
    const h = files();
    const session = another(h);
    const start = barrier();
    if (change === "deferred steer") h.agent.failures.holdTurn = start.promise;
    h.sessions.send({ session, ...input });
    await tick();
    await h.result("session_send", {
      session,
      ...h.attached,
      delivery: change === "deferred steer" ? "steer" : "queue",
    });
    h.sessions.send({ session, text: "next", delivery: "queue" });
    const version = h.data(session).queue!.version;
    if (change === "ceiling") {
      await h.sessions.setMode({ session: h.caller, mode: "full-access" });
      await h.sessions.setMode({ session, mode: "auto" });
    } else if (change === "switching") {
      h.agent.manual.switches = true;
      void h.sessions.setMode({ session, mode: "auto" });
    } else await h.sessions.setMode({ session: h.caller, mode: "ask" });
    start.resolve();
    await tick();
    if (change === "deferred steer") expect(stored(h, session)[0]!.kind).toBe("held");
    h.agent.report(done);
    await tick();
    expect(h.agent.last().turns).toEqual(["go", "next"]);
    expect(h.agent.last().steers).toEqual([]);
    expect(stored(h, session)).toMatchObject([{ kind: "held", origin: { session: h.caller } }]);
    expect(h.data(session).queue!.version).toBe(version + 2);
    expect(items(h, session)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: "notice", text: expect.stringMatching(/permission/) }),
      ]),
    );
    expect(queued(h, session)[0]!.attachments).toHaveLength(1);
  },
);

const agentOf = (h: Scene, session: string) =>
  h.agent.opened.findLast(({ options }) => options.sessionId === session)!;

async function chain(h: Scene, length: number) {
  const a = h.caller;
  const b = another(h);
  await h.result("session_send", { session: b, text: "1" });
  await tick();
  h.agent.report(done);
  for (let i = 2; i <= length; i++) {
    const session = i % 2 === 0 ? a : b;
    expect(
      await h.result("session_send", { session, text: String(i) }, session === a ? b : a),
    ).toEqual({ delivery: "started" });
    await tick();
    h.agent.opened.find((opened) => opened.options.sessionId === session)!.options.report(done);
  }
  return length % 2 === 0 ? { from: a, to: b } : { from: b, to: a };
}

test.each(["send", "taken", "returned", "restart"])(
  "hop eight via %s stops the ninth before copying or creating, until a person writes",
  async (route) => {
    const h = files();
    const { from, to } = await chain(h, 7);
    let after: Scene = h;
    if (route !== "send") {
      h.sessions.send({ session: to, text: "person" });
      await tick();
    }
    const delivery = route === "restart" ? "queue" : "steer";
    const eighth = await h.result<{ entry?: string }>(
      "session_send",
      { session: to, text: "eight", delivery },
      from,
    );
    const adapter = h.agent.opened.find((opened) => opened.options.sessionId === to)!;
    if (route === "restart") {
      after = setup({ db: h.db, dataDir: h.dataDir });
      expect(stored(after, to)[0]!.origin).toEqual({
        session: from,
        hops: 8,
        ceiling: "accept-edits",
      });
      after.sessions.send({ session: to, text: "resume" });
      await tick();
      after.agent.report(done);
    } else if (route === "taken" || route === "returned") {
      expect(adapter.steers).toEqual([{ key: eighth.entry, text: "eight" }]);
      expect(await h.call("session_send", { session: from, ...input }, to)).toEqual(
        refusal("limit_reached"),
      );
      if (route === "taken") adapter.options.report({ type: "message-taken", key: eighth.entry! });
      else adapter.options.report(done);
    }
    await tick();
    expect(items(after, to).at(-1)).toMatchObject({ text: "eight", from: { session: from } });
    const copy = vi.spyOn(after.attachments, "copy");
    const reason = {
      error:
        "limit_reached: This chain of sessions writing to each other has reached 8 messages with no person in it. A person must write to continue it.",
    };
    const size = after.sessions.size;
    expect(await after.call("session_start", h.attached, to)).toEqual(reason);
    expect(await after.call("session_send", { session: from, ...h.attached }, to)).toEqual(reason);
    expect(after.sessions.size).toBe(size);
    expect(queued(after, from)).toHaveLength(0);
    expect(copy).not.toHaveBeenCalled();
    expect(after.logs.at(-1)).toContain("8 messages");
    const running = after.agent.opened.find((opened) => opened.options.sessionId === to)!;
    running.options.report(done);
    await after.result("session_queue", { session: from }, to);
    expect(await after.call("session_send", { session: from, ...input }, to)).toEqual(reason);
    after.sessions.compact({ session: to });
    await tick();
    expect(await after.call("session_send", { session: from, ...input }, to)).toEqual(reason);
    running.options.report(done);
    after.sessions.send({ session: to, text: "person" });
    expect(await after.result("session_send", { session: from, ...input }, to)).toEqual({
      delivery: "started",
    });
  },
);

test("twenty independent sends keep hop one and page escaped text without skips", async () => {
  const h = setup();
  const session = another(h);
  h.sessions.send({ session, ...input });
  h.sessions.send({ session: h.caller, ...input });
  h.sessions.markUnread({ session });
  const ids: string[] = [];
  for (let i = 0; i < 20; i++) {
    const { entry } = await h.result<{ entry: string }>("session_send", {
      session,
      text: "\u0001".repeat(401) + i,
    });
    ids.push(entry);
  }
  expect(stored(h, session).map((e) => e.origin!.hops)).toEqual(Array(20).fill(1));
  expect(await h.call("session_send", { session, ...input })).toEqual(refusal("queue_full"));
  expect(h.logs.at(-1)).toContain("20 messages");
  const found: string[] = [];
  for (let i = 0; i < 20; i++) {
    const page = await h.result<{
      entries: { id: string; text: string; cut: boolean }[];
      next: number | null;
    }>("session_queue", { session, offset: found.length });
    expect(page.entries.length).toBeGreaterThan(0);
    for (const entry of page.entries) {
      expect(entry.cut).toBe(true);
      expect(entry.text).toHaveLength(400);
      expect(entry).not.toHaveProperty("origin");
      found.push(entry.id);
    }
    if (page.next === null) break;
    expect(page.next).toBe(found.length);
  }
  expect(found).toEqual(ids);
  expect(h.data(session)).toMatchObject({ unread: true, queue: { count: 20 } });
});

test("held entries count against the machine queue cap and a removed one frees a place", async () => {
  const h = setup({ maxQueued: 1 });
  const session = another(h);
  h.sessions.send({ session, ...input });
  const { entry } = await h.result<{ entry: string }>("session_send", { session, ...input });
  await h.sessions.setMode({ session: h.caller, mode: "ask" });
  h.agent.report(done);
  expect(stored(h, session)[0]!.kind).toBe("held");
  await h.sessions.setMode({ session: h.caller, mode: "accept-edits" });
  const target = another(h);
  h.sessions.send({ session: target, ...input });
  expect(await h.call("session_send", { session: target, ...input })).toEqual(
    refusal("queue_full"),
  );
  expect(h.logs.at(-1)).toContain("1 queued");
  await h.result("session_unqueue", { session, entry });
  expect(await h.result("session_send", { session: target, ...input })).toMatchObject({
    delivery: "queued",
  });
});

test.each(["session_start", "session_send"])(
  "%s rechecks hops when a steer arrives during a copy",
  async (tool) => {
    const h = files();
    const { from, to } = await chain(h, 7);
    h.sessions.send({ session: to, ...input });
    await tick();
    const gate = barrier();
    const copying = barrier();
    const copy = h.attachments.copy.bind(h.attachments);
    vi.spyOn(h.attachments, "copy").mockImplementationOnce(async (...args) => {
      const result = await copy(...args);
      copying.resolve();
      await gate.promise;
      return result;
    });
    const pending = h.call(
      tool,
      tool === "session_start" ? h.attached : { session: from, ...h.attached },
      to,
    );
    await copying.promise;
    await h.result("session_send", { session: to, ...input, delivery: "steer" }, from);
    gate.resolve();
    expect(await pending).toEqual(refusal("limit_reached"));
    expect(h.db.prepare("SELECT * FROM attachments").all()).toEqual([]);
    expect(h.sessions.size).toBe(2);
  },
);

test.each(["cancel", "revoke", "mode", "secret"])(
  "%s while a send waits for a worktree is respected before delivery",
  async (reason) => {
    const controller = new AbortController();
    const entered = barrier();
    const resume = barrier();
    const h = files({
      isFolder: async () => {
        entered.resolve();
        await resume.promise;
        return reason === "secret";
      },
    });
    await tick();
    h.db
      .prepare(
        "INSERT INTO worktrees VALUES ('tree', ?, NULL, '/repo', '/tree', '/tree', 'topic', '{}', 'head', 'creating', 0, NULL, NULL)",
      )
      .run(project);
    const session = h.sessions.start(
      { project, agent: "test", mode: "accept-edits" },
      {
        id: "tree",
        branch: "topic",
        state: "ready",
        folder: "/tree",
        sessionFolder: "/tree",
        repository: "/repo",
      },
    ).session.id;
    const text = randomUUID();
    h.sessions.send({ session: h.caller, ...input });
    await tick();
    const pending = h.call(
      "session_send",
      { session, ...h.attached, text },
      h.caller,
      controller.signal,
    );
    await entered.promise;
    expect(h.db.prepare("SELECT state FROM attachments").all()).toEqual([{ state: "pending" }]);
    if (reason === "secret") {
      await secret(h, h.caller, text);
      resume.resolve();
      expect(await pending).toHaveProperty("text");
      await tick();
      expect(h.agent.last().turns).toEqual(["[secret]"]);
      expect(items(h, session)[0]).toMatchObject({ text: "[secret]" });
      expect(h.data(session).title).toBe("[secret]");
      return;
    }
    if (reason === "cancel") controller.abort();
    if (reason === "revoke") endCalls(h.grant(h.caller), agentClosedText);
    if (reason === "mode") await h.sessions.setMode({ session: h.caller, mode: "ask" });
    if (reason !== "mode") expect(h.db.prepare("SELECT state FROM attachments").all()).toEqual([]);
    resume.resolve();
    expect(await pending).toEqual(
      reason === "mode" ? high : { error: reason === "cancel" ? cancelledText : agentClosedText },
    );
    await tick();
    expect(items(h, session)).toEqual([]);
    expect(h.data(session).worktree?.state).toBe("ready");
    expect(h.db.prepare("SELECT state FROM attachments").all()).toEqual(
      reason === "mode" ? [{ state: "pending" }] : [],
    );
  },
);

test.each(["cancel", "revoke", "higher", "lower"])(
  "%s while copying blocks a later send and discards pending copies",
  async (reason) => {
    const h = files();
    const controller = new AbortController();
    const session = another(h);
    const copy = h.attachments.copy.bind(h.attachments);
    vi.spyOn(h.attachments, "copy").mockImplementationOnce(async (...args) => {
      const files = await copy(...args);
      if (reason === "cancel") controller.abort();
      if (reason === "revoke") endCalls(h.grant(h.caller), agentClosedText);
      if (reason === "higher") await h.sessions.setMode({ session, mode: "auto" });
      if (reason === "lower") await h.sessions.setMode({ session: h.caller, mode: "ask" });
      return files;
    });
    const response = await h.call(
      "session_send",
      { session, ...h.attached },
      h.caller,
      controller.signal,
    );
    expect(response).toEqual(
      reason === "cancel"
        ? { error: cancelledText }
        : reason === "revoke"
          ? { error: agentClosedText }
          : high,
    );
    await tick();
    expect(items(h, session)).toEqual([]);
    expect(h.db.prepare("SELECT state FROM attachments").all()).toEqual([]);
  },
);

test("a start checks the mode after model listing and again on its first send", async () => {
  const h = files();
  const gate = barrier();
  h.agent.listing.hold = gate.promise;
  const listing = barrier();
  const list = h.agent.adapter.listModels.bind(h.agent.adapter);
  vi.spyOn(h.agent.adapter, "listModels").mockImplementationOnce((params) => {
    listing.resolve();
    return list(params);
  });
  const pending = h.call("session_start", { ...h.attached, model: "large" });
  await listing.promise;
  await h.sessions.setMode({ session: h.caller, mode: "ask" });
  gate.resolve();
  expect(await pending).toEqual(high);
  expect(h.sessions.size).toBe(1);
  expect(h.db.prepare("SELECT state FROM attachments").all()).toEqual([]);
  const start = h.sessions.start.bind(h.sessions);
  vi.spyOn(h.sessions, "start").mockImplementationOnce((params) => {
    const result = start(params);
    void h.sessions.setMode({ session: result.session.id, mode: "auto" });
    return result;
  });
  const child = await h.launch(h.attached);
  expect(child).toMatchObject({
    sent: false,
    code: expect.stringMatching(/^(not_allowed|session_busy)$/),
  });
  expect(items(h, child.session.id)).toEqual([]);
});

test("the launch limits still count starts with attachments, including failures, but never sends", async () => {
  const h = files();
  let id = h.caller;
  for (let n = 0; n < 4; n++) id = (await h.launch(h.attached, id)).session.id;
  expect(await h.call("session_start", h.attached, id)).toEqual(refusal("limit_reached"));
  expect(h.logs.at(-1)).toContain("4 levels");
  for (let n = 0; n < 9; n++) {
    expect(await h.call("session_start", { ...h.attached, agent: "missing" })).toEqual(
      refusal("agent_unavailable"),
    );
  }
  expect(await h.call("session_start", h.attached)).toEqual(refusal("limit_reached"));
  expect(h.logs.at(-1)).toContain("10 sessions");
  await h.result("session_send", { session: id, ...h.attached });
  h.clock.advance(3_600_000);
  expect((await h.launch(h.attached)).sent).toBe(true);
  expect(h.db.prepare("SELECT state FROM attachments WHERE state = 'pending'").all()).toEqual([]);
});

test("the 2,000th place includes a reservation and one more cannot start or unarchive", async () => {
  const h = files();
  const session = another(h);
  await h.sessions.archive({ session, archived: true });
  while (h.sessions.size < 1999) h.start();
  const release = h.sessions.reserve();
  expect(await h.call("session_start", h.attached)).toEqual(refusal("too_many_sessions"));
  expect(await h.call("session_update", { session, archived: false })).toEqual(
    refusal("too_many_sessions"),
  );
  release();
  expect((await h.launch(h.attached)).sent).toBe(true);
  expect(await h.call("session_send", { session, ...h.attached })).toEqual(
    refusal("too_many_sessions"),
  );
  expect(h.logs.at(-1)).toContain("2,000");
});

test("unsupported copies and failed creation are discarded, ordinary send failures remain pending", async () => {
  const h = files();
  const session = another(h);
  const states = () => h.db.prepare("SELECT state FROM attachments").all();
  Object.assign(h.agent.adapter.capabilities, { files: false });
  expect(await h.call("session_start", h.attached)).toEqual(refusal("unsupported"));
  expect(await h.call("session_send", { session, ...h.attached })).toEqual(refusal("unsupported"));
  expect(states()).toEqual([]);
  Object.assign(h.agent.adapter.capabilities, { files: true });
  expect(await h.call("session_start", { ...h.attached, agent: "missing" })).toEqual(
    refusal("agent_unavailable"),
  );
  expect(states()).toEqual([]);
  h.sessions.send({ session, ...input });
  expect(await h.call("session_send", { session, ...h.attached, delivery: "start" })).toEqual(
    refusal("session_busy"),
  );
  expect(states()).toEqual([{ state: "pending" }]);
  const error = randomUUID();
  vi.spyOn(h.sessions, "send").mockImplementationOnce(() => {
    throw new MethodError("session_busy", error);
  });
  const child = await h.launch(h.attached);
  expect(child).toMatchObject({
    sent: false,
    code: "session_busy",
    attachments: [{ name: "notes" }],
  });
  expect(states()).toEqual([{ state: "pending" }, { state: "pending" }]);
  expect(JSON.stringify([child, h.logs])).not.toContain(error);
});

test("path errors and limits name a position and never include the path", async () => {
  const h = files();
  for (const path of ["relative", "/absent/" + randomUUID(), "/a\0b", "/" + "🐋".repeat(1024)]) {
    const result = await h.call("session_start", { ...input, attachments: [h.path, path] });
    expect(result).toEqual({ error: expect.stringMatching(/^invalid_input: Attachment 2 /) });
    expect(JSON.stringify([result, h.logs])).not.toContain(path);
  }
  expect(h.logs.at(-1)).toContain("4096 bytes");
  expect(h.db.prepare("SELECT state FROM attachments").all()).toEqual([]);
});

async function secret(h: Scene, session: string, value: string) {
  const pending = h.sessions.askForSecret(
    session,
    { label: "Example", reason: null },
    new AbortController().signal,
  );
  h.sessions.answer({
    session,
    request: h.data(session).request!.id,
    answer: { kind: "secret", value },
  });
  await pending;
}

test("queue text, forwarded messages, titles, model choices and answers respect given secrets", async () => {
  const h = files();
  const session = (await h.launch()).session.id;
  h.sessions.send({ session: h.caller, ...input });
  await tick();
  const first = randomUUID(),
    second = randomUUID();
  const text = first + " " + second;
  h.sessions.send({ session, text, delivery: "queue" });
  await secret(h, h.caller, first);
  await secret(h, session, second);
  expect(await h.result("session_queue", { session })).toMatchObject({
    entries: [{ text: "[secret] [secret]" }],
  });
  await h.result("session_send", { session, text: first });
  expect(queued(h, session).at(-1)!.text).toBe("[secret]");
  await h.result("session_update", { session, title: first });
  expect(h.data(session).title).toBe("[secret]");
  for (const [name, args] of [
    ["session_set_model", { model: first }],
    ["session_set_model", { model: "large", thinkingLevel: first.slice(0, 32) + first }],
    ["session_send", { ...input, attachments: [join(h.root, first)] }],
    ["session_unqueue", { entry: first }],
  ] as const) {
    const result = await h.call(name, { session, ...args });
    expect(result).toHaveProperty("error");
    expect(JSON.stringify(result)).not.toContain(first);
  }
  const target = h.agent.opened.find((opened) => opened.options.sessionId === session)!;
  target.options.report({ type: "request", key: "q", details: { kind: "question", questions } });
  const request = h.data(session).request!.id;
  const changed = { session, request, answers: [{ chosen: [first], written: null }, answers[1]] };
  expect(await h.call("session_answer", changed)).toEqual(refusal("invalid_input"));
  await h.result("session_answer", {
    ...changed,
    answers: [{ chosen: [], written: first }, answers[1]],
  });
  expect(target.answers.at(-1)).toMatchObject({
    answer: { answers: [{ written: "[secret]" }, answers[1]] },
  });
  expect(h.logs.join(" ")).not.toContain(first);
});

test("a receipt during steer still returns the accepted id and never repeats the steer", async () => {
  const h = setup();
  const session = another(h);
  const open = h.agent.adapter.open.bind(h.agent.adapter);
  vi.spyOn(h.agent.adapter, "open").mockImplementationOnce(async (options) => {
    const adapter = await open(options);
    return {
      ...adapter,
      steer(key, text, attachments) {
        adapter.steer(key, text, attachments);
        options.report({ type: "message-taken", key });
      },
    };
  });
  h.sessions.send({ session, ...input });
  await tick();
  const result = await h.result("session_send", { session, text: "hello", delivery: "steer" });
  expect(h.agent.last().steers).toHaveLength(1);
  expect(result).toEqual({ delivery: "steered", entry: h.agent.last().steers[0]!.key });
  expect(queued(h, session)).toHaveLength(0);
  expect(items(h, session).at(-1)).toMatchObject({ text: "hello", from: { session: h.caller } });
});

test("ten long attachment names fit alongside the start result and send receipt without losing ids", async () => {
  const h = files();
  const copy = h.attachments.copy.bind(h.attachments);
  vi.spyOn(h.attachments, "copy").mockImplementation(async (...args) =>
    (await copy(...args)).map((file) => ({ ...file, name: "🐋".repeat(255) })),
  );
  const attachments = Array(10).fill(h.path);
  const started = await h.result<{
    session: { id: string };
    attachments: { id: string; cut?: boolean }[];
  }>("session_start", { ...input, attachments, title: "🐋".repeat(100) });
  const session = started.session.id;
  const sent = await h.result<{ attachments: { id: string; cut?: boolean }[] }>("session_send", {
    session,
    text: "",
    attachments,
  });
  for (const result of [started, sent]) {
    expect(result.attachments).toHaveLength(10);
    expect(result.attachments.every((file) => file.cut)).toBe(true);
    expect(new Set(result.attachments.map((file) => file.id)).size).toBe(10);
  }
  expect(queued(h, session)[0]!.attachments!.map((file) => file.id)).toEqual(
    sent.attachments.map((file) => file.id),
  );
  await tick();
  agentOf(h, session).options.report(done);
  await tick();
  expect(
    agentOf(h, session).turnAttachments.map((files) => files.map((file) => file.path)),
  ).toEqual(
    [started, sent].map((result) =>
      result.attachments.map(({ id }) => join(h.dataDir, "attachments", id, "notes")),
    ),
  );
});

test("model and level read back from the session and attachment names are scrubbed for both sessions", async () => {
  const h = files();
  const session = another(h);
  for (const id of [h.caller, session]) h.sessions.send({ session: id, ...input });
  await tick();
  const callerSecret = randomUUID().slice(0, 12),
    targetSecret = randomUUID().slice(0, 12);
  await secret(h, h.caller, callerSecret);
  await secret(h, session, targetSecret);
  const read = h.sessions.conversation.bind(h.sessions);
  const original = read();
  vi.spyOn(h.sessions, "conversation").mockImplementation(() => ({
    ...original,
    session: (id) => {
      const row = original.session(id);
      return { ...row, data: { ...row.data, model: targetSecret, thinkingLevel: callerSecret } };
    },
  }));
  expect(await h.result("session_set_model", { session, model: null })).toEqual({
    model: "[secret]",
    thinkingLevel: "[secret]",
  });
  const copy = h.attachments.copy.bind(h.attachments);
  vi.spyOn(h.attachments, "copy").mockImplementation(async (...args) =>
    (await copy(...args)).map((file) => ({ ...file, name: callerSecret + "-" + targetSecret })),
  );
  expect(await h.result("session_send", { session, ...h.attached })).toMatchObject({
    attachments: [{ name: "[secret]-[secret]" }],
  });
  expect(
    await h.call("session_set_model", { session, model: "large", thinkingLevel: callerSecret }),
  ).toEqual(refusal("invalid_input"));
});

test("a failed first send never quotes the input or adapter message", async () => {
  const h = setup();
  const hostile = randomUUID();
  vi.spyOn(h.sessions, "send").mockImplementationOnce(() => {
    throw new MethodError("invalid_input", hostile);
  });
  const result = await h.launch({ text: hostile });
  expect(result).toMatchObject({ sent: false, code: "invalid_input" });
  expect(JSON.stringify([result, h.logs])).not.toContain(hostile);
});

test("a cancellation after the send commits does not reclaim its files", async () => {
  const h = files();
  const session = another(h);
  const controller = new AbortController();
  const send = h.sessions.send.bind(h.sessions);
  vi.spyOn(h.sessions, "send").mockImplementationOnce((params) => {
    const result = send(params);
    controller.abort();
    return result;
  });
  expect(
    await h.call("session_send", { session, ...h.attached }, h.caller, controller.signal),
  ).toEqual({ error: cancelledText });
  expect(items(h, session)[0]).toMatchObject({ attachments: [{ name: "notes" }] });
  expect(h.db.prepare("SELECT state FROM attachments").all()).toEqual([{ state: "sent" }]);
});

test("an archived target remains the same session throughout a model listing", async () => {
  const h = setup();
  const session = another(h);
  await h.sessions.archive({ session, archived: true });
  const listing = barrier();
  h.agent.listing.hold = listing.promise;
  const pending = h.result("session_set_model", { session, model: "small" });
  await tick();
  for (let i = 0; i < 101; i++) await h.sessions.archive({ session: another(h), archived: true });
  expect(await h.call("session_set_model", { session, model: null })).toEqual(
    refusal("session_busy"),
  );
  listing.resolve();
  expect(await pending).toEqual({ model: "small", thinkingLevel: null });
  expect(h.data(session)).toMatchObject({ model: "small", archivedAt: h.clock.now() });
});

test("a model switch refused by capability or a failed adapter leaves no model or input in the log", async () => {
  const h = setup({ mode: "full-access" });
  const unsupported = h.sessions.start({ agent: "high", project }).session.id;
  expect(await h.call("session_set_model", { session: unsupported, model: null })).toEqual(
    refusal("unsupported"),
  );
  const session = await h.running();
  h.agent.manual.modelSwitches = true;
  const pending = h.call("session_set_model", { session, model: "large" });
  await tick();
  const message = randomUUID();
  h.agent.pendingModels[0]!.settle({ outcome: "failed", text: message });
  const failure = await pending;
  expect(failure).toEqual(refusal("agent_unavailable"));
  expect(h.data(session).model).toBeNull();
  expect(JSON.stringify([failure, h.logs])).not.toContain(message);
});

test.each(mutations)("%s does no work after cancellation before entry", async (name, args) => {
  const h = setup();
  const session = another(h);
  const state = h.data(session);
  expect(await h.call(name, { session, ...args }, h.caller, AbortSignal.abort())).toEqual({
    error: cancelledText,
  });
  await tick();
  expect(h.data(session)).toEqual(state);
  expect(h.agent.opened).toEqual([]);
  expect(h.logs.filter((line) => line.includes(name))).toEqual([
    expect.stringContaining("cancelled"),
  ]);
});

test("a title and first message use secrets given during the model listing", async () => {
  const h = setup();
  h.sessions.send({ session: h.caller, ...input });
  await tick();
  const gate = barrier();
  h.agent.listing.hold = gate.promise;
  const value = randomUUID();
  const pending = h.launch({ title: value, text: value, model: "small" });
  await tick();
  expect(h.agent.listings).toHaveLength(1);
  await secret(h, h.caller, value);
  gate.resolve();
  const { session } = await pending;
  expect(h.data(session.id).title).toBe("[secret]");
  expect(items(h, session.id)[0]).toMatchObject({ text: "[secret]" });
});

test("a given value in a session id leaves question, steer and follow-up attribution intact", async () => {
  const h = setup();
  const session = (await h.launch()).session.id;
  await tick();
  const text = h.caller.slice(0, 6);
  await secret(h, session, text);
  ask(h, "q");
  const request = h.data(session).request!.id;
  await h.result("session_answer", { session, request, answers });
  const { entry } = await h.result<{ entry: string }>("session_send", {
    session,
    text,
    delivery: "steer",
  });
  agentOf(h, session).options.report({ type: "message-taken", key: entry });
  await h.result("session_send", { session, text });
  agentOf(h, session).options.report(done);
  await tick();
  const timeline = items(h, session);
  expect(timeline.find((item) => item.id === request)).toMatchObject({
    answeredBy: { session: h.caller },
  });
  expect(timeline.filter((item) => item.kind === "user").slice(1)).toMatchObject([
    { from: { session: h.caller }, text: "[secret]" },
    { from: { session: h.caller }, text: "[secret]" },
  ]);
});

test("a failed steer and answer log the error kind and keep the arguments private", async () => {
  const h = setup();
  const open = h.agent.adapter.open.bind(h.agent.adapter);
  vi.spyOn(h.agent.adapter, "open").mockImplementationOnce(async (options) => ({
    ...(await open(options)),
    steer(_key, text) {
      throw new TypeError(text);
    },
    answer(_key, answer) {
      throw new RangeError(JSON.stringify(answer));
    },
  }));
  const session = (await h.launch()).session.id;
  await tick();
  const text = randomUUID();
  const written = randomUUID();
  await h.result("session_send", { session, text, delivery: "steer" });
  ask(h, "q");
  await h.result("session_answer", {
    session,
    request: h.data(session).request!.id,
    answers: [{ chosen: [], written }, answers[1]],
  });
  await tick();
  const logs = h.logs.join("\n");
  expect(logs).not.toContain(text);
  expect(logs).not.toContain(written);
  expect(logs).toMatch(/queued message .*TypeError/);
  expect(logs).toMatch(/answer .*RangeError/);
});

test.each(["session_send", "session_start"])(
  "%s logs the attachment count limit without any input",
  async (tool) => {
    const h = setup();
    const path = "/" + randomUUID();
    const target = tool === "session_send" ? { session: another(h) } : {};
    expect(
      await h.call(tool, { ...target, ...input, attachments: Array(11).fill(path) }),
    ).toHaveProperty("error");
    const lines = h.logs.filter((line) => line.includes(tool));
    expect(lines).toEqual([expect.stringMatching(/invalid_params.*attachments.*10\b/)]);
    expect(lines[0]).not.toContain(path);
  },
);

test.each([
  ["session_send", { text: "🐋".repeat(20_001) }, "text", "20000"],
  ["session_update", { snoozeMinutes: -1 }, "snoozeMinutes", "0"],
  [
    "session_answer",
    { request: "a", answers: [{ chosen: Array(17).fill("x"), written: null }] },
    "chosen",
    "16",
  ],
] as const)("%s logs the field and its schema bound", async (tool, args, field, limit) => {
  const h = setup();
  expect(await h.call(tool, { session: another(h), ...args })).toHaveProperty("error");
  expect(h.logs.at(-1)).toContain(field + " " + limit);
});

test.each(["session_send", "session_start"])(
  "%s allows exactly 60 seconds from arrival for copying",
  async (tool) => {
    const h = files();
    const target = tool === "session_send" ? { session: another(h) } : {};
    const pending = h.call(tool, { ...target, ...h.attached });
    h.clock.advance(60_000);
    expect(await pending).toEqual(refusal("timed_out"));
    expect(h.db.prepare("SELECT * FROM attachments").all()).toEqual([]);
    expect(h.agent.opened).toHaveLength(0);
    const allowed = h.call(tool, { ...target, ...h.attached });
    h.clock.advance(59_999);
    expect(await allowed).toHaveProperty("text");
  },
);

test("cancellation during adapter opening prevents the model switch", async () => {
  const h = setup();
  const session = another(h);
  const gate = barrier();
  h.agent.failures.hold = gate.promise;
  h.sessions.send({ session, ...input });
  await tick();
  const controller = new AbortController();
  const pending = h.call(
    "session_set_model",
    { session, model: "small" },
    h.caller,
    controller.signal,
  );
  await tick();
  expect(h.agent.listings).toHaveLength(1);
  expect(h.agent.opened).toHaveLength(0);
  controller.abort();
  expect(await pending).toEqual({ error: cancelledText });
  gate.resolve();
  await tick();
  expect(h.agent.last().modelSwitches).toEqual([]);
  expect(h.data(session).model).toBeNull();
});

test("the archived session cache returns to its limit as soon as switches finish", async () => {
  const h = setup();
  const gate = barrier();
  h.agent.listing.hold = gate.promise;
  const switches = [];
  for (let n = 0; n < 104; n++) {
    const session = another(h);
    await h.sessions.archive({ session, archived: true });
    switches.push(h.sessions.setModel({ session, model: "small", thinkingLevel: null }));
  }
  expect(h.sessions.held - h.sessions.size).toBe(104);
  gate.resolve();
  await Promise.all(switches);
  expect(h.sessions.held - h.sessions.size).toBe(100);
});
