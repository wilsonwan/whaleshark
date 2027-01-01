import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, onTestFinished, test, vi } from "vite-plus/test";
import { errorCode, type ParsedParams, type Schedule } from "@whaleshark/protocol";
import type { AdapterEvent, AgentCheck } from "../adapter.ts";
import { Attachments } from "../attachments/attachments.ts";
import { Directory } from "../directory.ts";
import { MethodError } from "../method-error.ts";
import { storageFull } from "../full-disk.ts";
import type { Call } from "../methods.ts";
import { Sessions } from "../sessions.ts";
import { Timeline } from "../timeline.ts";
import { memoryDatabase, setupHandlers } from "../test-connection.ts";
import { TestClock, testAdapter } from "../test-sessions.ts";

const minute = 60_000;
const project = "p";
const prompt = "Say what changed";
const done = { type: "turn-ended", outcome: "done" } as const;
type Way = "queue" | "steer" | "fresh";
const into = (session: string, delivery?: Way) =>
  ({ kind: "self", session, ...(delivery && { delivery }) }) as const;

const command = {
  type: "background",
  works: [{ key: "job", kind: "command", text: "Build", since: 1 }],
} as const satisfies AdapterEvent;
const subagent = {
  kind: "subagent",
  name: null,
  description: "",
  depth: 1,
  status: "running",
  progress: null,
  result: null,
  resultCut: false,
  duration: null,
} as const;
const question = {
  type: "request",
  key: "ask",
  details: {
    kind: "question",
    questions: [{ text: "Go?", header: null, options: [], multiple: false, written: true }],
  },
} as const satisfies AdapterEvent;
const permission = {
  type: "request",
  key: "ask",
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
} as const satisfies AdapterEvent;

function setup({
  db = memoryDatabase(),
  clock = new TestClock(),
  steer = true,
  path = "/srv/api",
  trust = "trusted",
} = {}) {
  if (!db.prepare("SELECT 1 FROM projects").get())
    db.prepare("INSERT INTO projects(id,name,path,trust) VALUES(?,'API',?,?)").run(
      project,
      path,
      trust,
    );
  const agent = testAdapter("test", undefined, { steer, subagents: true });
  let found: AgentCheck = { state: "ready", version: null };
  agent.adapter.check = async () => found;
  let access!: () => unknown;
  const handlers = setupHandlers({
    virtualFolders: ["/srv/api"],
    db,
    directory: new Directory(),
    sessionClock: clock,
    environment: async () => ({}),
    adapters: [agent.adapter],
    onTools: (tools) => {
      access = tools.sessions;
    },
  });
  const sessions = access();
  if (!(sessions instanceof Sessions)) throw new Error("No sessions");
  const schedules = sessions.schedules!;
  const settle = async () => {
    for (let i = 0; i < 5; i++) await new Promise<void>((resolve) => setImmediate(resolve));
  };
  const report = async (event: AdapterEvent) => {
    agent.report(event);
    await settle();
  };
  const start = () =>
    sessions.start({ project, agent: "test", model: "large", thinkingLevel: "high", mode: "auto" })
      .session.id;
  const send = async (session: string, text = "First") => {
    sessions.send({ session, text });
    await settle();
  };
  const create = async (target: Schedule["target"], more = {}) => {
    const params: ParsedParams<"schedules.create"> = {
      name: "Report",
      enabled: false,
      trigger: { kind: "time", time: { kind: "every", minutes: 15 } },
      prompt,
      target,
      ...more,
    };
    return (await schedules.create(params)).schedule.id;
  };
  const run = async (id: string) => {
    schedules.runNow(id);
    await settle();
    return schedules.runs({ id }).runs[0]!;
  };
  const items = (session: string) => sessions.fetch({ session }).items;
  const kinds = (session: string) =>
    items(session).flatMap((item) =>
      item.kind === "user" || item.kind === "agent-switch"
        ? [item.kind === "user" ? item.text : item.kind]
        : [],
    );
  const queue = (session: string) => sessions.queue({ session }).entries;
  const marks = () =>
    db.prepare("SELECT count(*) AS n FROM settings WHERE name GLOB 'queue-fresh:*'").get()!.n;
  const call = (handler: "settings.update", params: ParsedParams<"settings.update">) =>
    handlers[handler](params, {} as Call);
  return {
    agent,
    sessions,
    schedules,
    clock,
    db,
    settle,
    report,
    start,
    send,
    create,
    run,
    items,
    kinds,
    queue,
    marks,
    call,
    setAgent: (enabled: boolean) =>
      handlers["projects.setChoices"](
        { project, agentOverride: { agent: "test", enabled } },
        {} as Call,
      ),
    opened: agent.opened,
    turns: () => agent.opened.map(({ turns }) => turns),
    record: (session: string) => sessions.scheduleTarget(session),
    answer: async (session: string, answer: ParsedParams<"sessions.answer">["answer"]) => {
      const open = items(session).findLast((item) => item.kind === "request");
      if (open?.kind !== "request") throw new Error("Nothing asks");
      sessions.answer({ session, request: open.request, answer });
      await settle();
    },
    found: (check: AgentCheck) => {
      found = check;
    },
  };
}

test("without the field, or with queue, a run waits for the end of the turn", async () => {
  for (const way of [undefined, "queue"] as const) {
    const h = setup();
    const session = h.start();
    await h.send(session);
    expect(await h.run(await h.create(into(session, way)))).toMatchObject({ outcome: "sent" });
    expect(h.agent.last().steers).toEqual([]);
    expect(h.queue(session)).toMatchObject([{ kind: "follow-up", text: prompt }]);
    await h.report(done);
    expect(h.turns()).toEqual([["First", prompt]]);
    expect(h.kinds(session)).toEqual(["First", prompt]);
  }
});

test("steer joins the running turn, and starts one in a session that rests", async () => {
  const h = setup();
  const session = h.start();
  const id = await h.create(into(session, "steer"));
  expect(await h.run(id)).toMatchObject({ outcome: "sent" });
  expect(h.turns()).toEqual([[prompt]]);
  expect(await h.run(id)).toMatchObject({ outcome: "sent", session });
  const [steer] = h.agent.last().steers;
  expect(steer).toMatchObject({ text: prompt });
  await h.report({ type: "message-taken", key: steer!.key });
  expect(h.items(session).at(-1)).toMatchObject({
    kind: "user",
    text: prompt,
    automatic: "schedule",
    automaticId: id,
  });
  await h.report(done);
  expect(h.kinds(session)).toEqual([prompt, prompt]);
  expect(h.turns()).toEqual([[prompt]]);
  expect(h.queue(session)).toEqual([]);
});

type Answer = ParsedParams<"sessions.answer">["answer"];
const waits: { name: string; asks: AdapterEvent; answer: Answer }[] = [
  {
    name: "question",
    asks: question,
    answer: { kind: "question", answers: [{ chosen: [], written: "Yes" }] },
  },
  { name: "permission", asks: permission, answer: { kind: "approval", choice: "yes" } },
];

test.each(waits)("steer waits while a $name is open", async ({ asks, answer }) => {
  const h = setup();
  const session = h.start();
  await h.send(session);
  await h.report(asks);
  const id = await h.create(into(session, "steer"));
  expect(await h.run(id)).toMatchObject({ outcome: "sent" });
  await h.answer(session, answer);
  expect(h.agent.last().steers).toEqual([]);
  expect(h.turns()).toEqual([["First"]]);
  await h.report(done);
  expect(h.agent.last().steers).toEqual([]);
  expect(h.turns()).toEqual([["First", prompt]]);
});

test("steer into a turn that has yet to start waits when the turn first asks for trust", async () => {
  const path = mkdtempSync(join(tmpdir(), "deliveries-"));
  onTestFinished(() => rmSync(path, { recursive: true, force: true }));
  writeFileSync(join(path, ".mcp.json"), "{}");
  const h = setup({ path, trust: "ask" });
  const session = h.start();
  const id = await h.create(into(session, "steer"));
  h.sessions.send({ session, text: "First" });
  h.schedules.runNow(id);
  expect(h.queue(session)).toMatchObject([{ kind: "steer" }]);
  await expect.poll(() => h.queue(session)).toMatchObject([{ kind: "follow-up" }]);
  await h.answer(session, { kind: "trust", trusted: true });
  await expect.poll(() => h.turns()).toEqual([["First"]]);
  expect(h.agent.last().steers).toEqual([]);
  await h.report(done);
  expect(h.turns()).toEqual([["First", prompt]]);
});

test("steer waits when the agent takes no message in a turn, stops or only compacts", async () => {
  const deaf = setup({ steer: false });
  const session = deaf.start();
  await deaf.send(session);
  expect(await deaf.run(await deaf.create(into(session, "steer")))).toMatchObject({
    outcome: "sent",
  });
  expect(deaf.agent.last().steers).toEqual([]);
  await deaf.report(done);
  expect(deaf.turns()).toEqual([["First", prompt]]);

  const h = setup();
  const other = h.start();
  const id = await h.create(into(other, "steer"));
  await h.send(other);
  await h.report(done);
  h.sessions.compact({ session: other });
  await h.settle();
  await h.run(id);
  expect(h.agent.last().steers).toEqual([]);
  await h.report(done);
  expect(h.turns()).toEqual([["First", prompt]]);
  const stopping = h.sessions.stop({ session: other });
  await h.run(id);
  expect(h.agent.last().steers).toEqual([]);
  await h.report({ type: "turn-ended", outcome: "interrupted" });
  await stopping;
  expect(h.queue(other)).toMatchObject([{ kind: "follow-up", text: prompt }]);
});

test("each fresh run has an agent of its own, and the earlier ones can be read", async () => {
  const h = setup();
  const session = h.start();
  const id = await h.create(into(session, "fresh"));
  expect(await h.run(id)).toMatchObject({ outcome: "sent" });
  await h.report({ type: "reference", reference: "one" });
  expect(h.record(session).title).toBe(prompt);
  await h.report(done);
  const before = h.record(session);
  expect(await h.run(id)).toMatchObject({ outcome: "sent" });
  await h.report({ type: "reference", reference: "two" });
  await h.report(done);
  expect(h.turns()).toEqual([[prompt], [prompt]]);
  expect(h.opened.map(({ options }) => options.reference)).toEqual([undefined, undefined]);
  expect(h.opened[0]!.closes).toBe(1);
  expect(h.kinds(session)).toEqual([prompt, "agent-switch", prompt]);
  const { model, thinkingLevel, mode, agent } = before;
  expect(h.record(session)).toMatchObject({ model, thinkingLevel, mode, agent });
  expect(h.opened[1]!.options).toMatchObject({ model: "large", thinkingLevel: "high" });
  expect(h.queue(session)).toEqual([]);
  expect(h.marks()).toBe(0);
});

test("an agent that was just started anew is not started anew again, unless it waits for a summary", async () => {
  const h = setup();
  const session = h.start();
  const id = await h.create(into(session, "fresh"));
  const anew = (giveSummary: boolean) =>
    h.sessions.switchAgent(
      { session, agent: "test", giveSummary },
      { get: async () => ({ state: "ready", version: null }) },
    );
  await h.send(session);
  await h.report(done);
  await anew(false);
  await h.run(id);
  await h.report(done);
  expect(h.kinds(session)).toEqual(["First", "agent-switch", prompt]);
  await anew(true);
  await h.run(id);
  await h.report(done);
  expect(h.kinds(session).slice(3)).toEqual(["agent-switch", "agent-switch", prompt]);
  expect(h.turns().at(-1)).toEqual([prompt]);
});

test("fresh waits for the turn, a subagent and the background, and ends none of them", async () => {
  const h = setup();
  const session = h.start();
  const id = await h.create(into(session, "fresh"));
  await h.send(session);
  expect(await h.run(id)).toMatchObject({ outcome: "sent" });
  expect(h.queue(session)).toMatchObject([{ kind: "follow-up", text: prompt }]);
  await h.report({ type: "item-added", key: "child", content: subagent });
  await h.report(command);
  await h.report(done);
  expect(h.opened).toHaveLength(1);
  h.clock.advance(minute);
  await h.settle();
  expect(h.opened).toHaveLength(1);
  expect(h.opened[0]).toMatchObject({ closes: 0, interrupts: 0 });
  await h.report({ type: "background", works: [] });
  await h.report({ type: "item-changed", key: "child", content: { ...subagent, status: "done" } });
  h.clock.advance(minute);
  await h.settle();
  expect(h.turns()).toEqual([["First"], [prompt]]);
  h.clock.advance(5 * minute);
  await h.settle();
  expect(h.kinds(session)).toEqual(["First", "agent-switch", prompt]);
});

test("a fresh message that waits for the background lets the messages behind it go out", async () => {
  const h = setup();
  const session = h.start();
  const id = await h.create(into(session, "fresh"));
  await h.send(session);
  await h.report(command);
  await h.report(done);
  await h.run(id);
  await h.send(session, "Second");
  h.sessions.send({ session, text: "Third", delivery: "queue" });
  h.sessions.send({ session, text: "Fourth", delivery: "queue" });
  await h.report(done);
  expect(h.turns()).toEqual([["First", "Second", "Third"]]);
  await h.report(done);
  expect(h.turns()).toEqual([["First", "Second", "Third", "Fourth"]]);
  await h.report(done);
  h.clock.advance(minute);
  await h.settle();
  expect(h.queue(session)).toMatchObject([{ kind: "follow-up", text: prompt }]);
  expect(h.opened[0]).toMatchObject({ closes: 0, interrupts: 0 });
  await h.report({ type: "background", works: [] });
  h.clock.advance(minute);
  await h.settle();
  expect(h.turns()).toEqual([["First", "Second", "Third", "Fourth"], [prompt]]);
  expect(h.queue(session)).toEqual([]);
});

test("behind a waiting fresh message, one that met a full disk is sent a second later", async () => {
  const h = setup();
  const session = h.start();
  const id = await h.create(into(session, "fresh"));
  await h.send(session);
  await h.report(command);
  await h.report(done);
  await h.run(id);
  await h.send(session, "Second");
  h.sessions.send({ session, text: "Third", delivery: "queue" });
  const begin = vi.spyOn(Timeline.prototype, "beginTurn").mockImplementationOnce(() => {
    throw storageFull();
  });
  onTestFinished(() => begin.mockRestore());
  await h.report(done);
  expect(h.turns()).toEqual([["First", "Second"]]);
  h.clock.advance(1000);
  await h.settle();
  expect(h.turns()).toEqual([["First", "Second", "Third"]]);
  expect(h.queue(session)).toMatchObject([{ kind: "follow-up", text: prompt }]);
});

test("a message that cannot be sent is reported once while a fresh one waits", async () => {
  const h = setup();
  const session = h.start();
  const id = await h.create(into(session, "fresh"));
  await h.send(session);
  await h.report(command);
  await h.report(done);
  await h.run(id);
  await h.send(session, "Second");
  h.sessions.send({ session, text: "Third", delivery: "queue" });
  const files = vi.spyOn(Attachments.prototype, "requireFiles").mockImplementation(() => {
    throw new MethodError(errorCode.notFound, "It is gone");
  });
  onTestFinished(() => files.mockRestore());
  await h.report(done);
  for (let i = 0; i < 3; i++) {
    h.clock.advance(minute);
    await h.settle();
  }
  expect(h.items(session).filter(({ kind }) => kind === "notice")).toHaveLength(1);
  expect(h.queue(session)).toMatchObject([{ text: prompt }, { text: "Third" }]);
  files.mockRestore();
  await h.report({ type: "background", works: [] });
  h.clock.advance(minute);
  await h.settle();
  await h.report(done);
  expect(h.turns()).toEqual([
    ["First", "Second"],
    [prompt, "Third"],
  ]);
});

test("a stop does not keep a later look at the waiting fresh message from being made", async () => {
  const h = setup();
  const session = h.start();
  const id = await h.create(into(session, "fresh"));
  await h.send(session);
  await h.report(command);
  await h.report(done);
  await h.run(id);
  await h.send(session, "Second");
  const stopping = h.sessions.stop({ session });
  await h.report({ type: "turn-ended", outcome: "interrupted" });
  await stopping;
  await h.send(session, "Third");
  await h.report(command);
  await h.report(done);
  await h.report({ type: "background", works: [] });
  for (let i = 0; i < 2; i++) {
    h.clock.advance(minute);
    await h.settle();
  }
  expect(h.turns().at(-1)).toEqual([prompt]);
  expect(h.queue(session)).toEqual([]);
});

test("a run that failed or was stopped does not hold the next fresh one", async () => {
  const h = setup();
  const session = h.start();
  const id = await h.create(into(session, "fresh"));
  await h.run(id);
  await h.report({ type: "turn-ended", outcome: "failed", error: "No" });
  await h.run(id);
  expect(h.turns()).toEqual([[prompt], [prompt]]);
  const stopping = h.sessions.stop({ session });
  await h.report({ type: "turn-ended", outcome: "interrupted" });
  await stopping;
  await h.run(id);
  expect(h.turns()).toEqual([[prompt], [prompt], [prompt]]);
});

test("no message comes between the new agent and the run it is for", async () => {
  const h = setup();
  const session = h.start();
  const id = await h.create(into(session, "fresh"));
  const other = await h.create(into(session), { prompt: "Second" });
  await h.send(session);
  await h.report(done);
  let close!: () => void;
  h.agent.failures.holdClose = new Promise((resolve) => (close = resolve));
  await h.run(id);
  expect(h.opened[0]!.closes).toBe(1);
  expect(await h.run(other)).toMatchObject({ outcome: "starting" });
  close();
  await h.settle();
  expect(h.schedules.runs({ id: other }).runs).toMatchObject([{ outcome: "sent" }]);
  expect(h.turns()).toEqual([["First"], [prompt]]);
  await h.report(done);
  expect(h.turns()).toEqual([["First"], [prompt, "Second"]]);
});

test.each(["edited", "removed"])(
  "a message that is %s meanwhile is not sent as a run",
  async (how) => {
    const h = setup();
    const session = h.start();
    const id = await h.create(into(session, "fresh"));
    await h.send(session);
    await h.report(done);
    let close!: () => void;
    h.agent.failures.holdClose = new Promise((resolve) => (close = resolve));
    await h.run(id);
    const entry = h.queue(session)[0]!.id;
    if (how === "edited") h.sessions.editQueued({ session, entry, text: "Mine" });
    else h.sessions.unqueue({ session, entry });
    close();
    await h.settle();
    expect(h.turns()).toEqual(how === "edited" ? [["First"], ["Mine"]] : [["First"]]);
    expect(h.kinds(session)).toEqual([
      "First",
      "agent-switch",
      ...(how === "edited" ? ["Mine"] : []),
    ]);
    const last = h.items(session).at(-1);
    if (how === "edited") expect(last).not.toHaveProperty("automatic");
    expect(h.marks()).toBe(0);
  },
);

test("fresh in a session with a worktree does not wait for itself", async () => {
  const home = mkdtempSync(join(tmpdir(), "deliveries-"));
  const [folder, tree] = [join(home, "project"), join(home, "tree")];
  const record = join(folder, "worktrees", "tree");
  mkdirSync(record, { recursive: true });
  mkdirSync(tree);
  writeFileSync(join(tree, ".git"), "gitdir: " + record);
  writeFileSync(join(record, "gitdir"), join(tree, ".git"));
  writeFileSync(join(record, "whaleshark"), "tree");
  const h = setup({ path: folder });
  onTestFinished(async () => {
    await h.sessions.close();
    rmSync(home, { recursive: true, force: true });
  });
  h.db
    .prepare(
      "INSERT INTO worktrees (id,project_id,repository,folder,session_folder,branch,base,base_commit,state,created) VALUES ('tree','p',?,?,?,'topic','{}','head','creating',0)",
    )
    .run(folder, tree, tree);
  const session = h.sessions.start(
    { project, agent: "test" },
    {
      id: "tree",
      branch: "topic",
      state: "ready",
      repository: folder,
      folder: tree,
      sessionFolder: tree,
    },
  ).session.id;
  const id = await h.create(into(session, "fresh"));
  h.schedules.runNow(id);
  await expect.poll(() => h.turns()).toEqual([[prompt]]);
  await h.report(done);
  h.schedules.runNow(id);
  await expect.poll(() => h.turns()).toEqual([[prompt], [prompt]]);
  expect(h.kinds(session)).toEqual([prompt, "agent-switch", prompt]);
});

test("a fresh message outlives a restart of the server", async () => {
  const first = setup();
  const session = first.start();
  const id = await first.create(into(session, "fresh"));
  await first.send(session);
  await first.report({ type: "reference", reference: "old" });
  await first.report(command);
  await first.report(done);
  await first.run(id);
  expect(first.queue(session)).toHaveLength(1);
  await first.report({ type: "background", works: [] });
  await first.sessions.close();
  const next = setup({ db: first.db, clock: first.clock });
  next.sessions.goOnAfterRestart();
  await next.settle();
  for (let i = 0; i < 3 && !next.opened.length; i++) {
    next.clock.advance(minute);
    await next.settle();
  }
  while (!next.turns().flat().includes(prompt)) await next.report(done);
  expect(next.opened.at(-1)!.options.reference).toBeUndefined();
  expect(next.opened.at(-1)!.turns).toEqual([prompt]);
  expect(next.kinds(session).filter((kind) => kind === "agent-switch")).toHaveLength(1);
  expect(next.marks()).toBe(0);
});

test("a waiting fresh message that the person edits or sends goes to the agent that is there", async () => {
  const h = setup();
  const session = h.start();
  const id = await h.create(into(session, "fresh"));
  await h.send(session);
  await h.run(id);
  expect(h.marks()).toBe(1);
  h.sessions.editQueued({ session, entry: h.queue(session)[0]!.id, text: "Mine" });
  expect(h.marks()).toBe(0);
  await h.report(done);
  expect(h.turns()).toEqual([["First", "Mine"]]);
  await h.run(id);
  h.sessions.sendQueued({ session, entry: h.queue(session)[0]!.id });
  expect(h.marks()).toBe(0);
  const { steers } = h.agent.last();
  expect(steers).toMatchObject([{ text: prompt }]);
  await h.report(done);
  expect(h.turns()).toEqual([["First", "Mine", prompt]]);
  await h.report(command);
  await h.report(done);
  await h.run(id);
  h.sessions.sendQueued({ session, entry: h.queue(session)[0]!.id });
  await h.settle();
  expect(h.turns()).toEqual([["First", "Mine", prompt, prompt]]);
  expect(h.kinds(session)).not.toContain("agent-switch");
});

test("an automation waiting for a fresh agent stays held when the folder turns it off", async () => {
  const h = setup();
  const session = h.start();
  const id = await h.create(into(session, "fresh"));
  await h.send(session);
  await h.run(id);
  await h.setAgent(false);
  await h.report(done);
  expect(h.queue(session)).toMatchObject([{ text: prompt, held: true }]);
  expect(h.items(session).at(-1)).toMatchObject({
    kind: "notice",
    text: expect.stringContaining("folder"),
  });
  const count = h.items(session).length;
  await h.setAgent(true);
  h.clock.advance(minute);
  await h.settle();
  expect(h.items(session)).toHaveLength(count);
  expect(h.turns()).toEqual([["First"]]);
  expect(h.queue(session)).toMatchObject([{ text: prompt, held: true }]);
  h.sessions.sendQueued({ session, entry: h.queue(session)[0]!.id });
  await h.settle();
  expect(h.turns()).toEqual([["First", prompt]]);
  expect(h.marks()).toBe(0);
});

test("an agent that cannot start keeps the message in the queue with a notice", async () => {
  const h = setup();
  const session = h.start();
  const id = await h.create(into(session, "fresh"));
  await h.send(session);
  await h.report(done);
  await h.call("settings.update", { agentPreferences: { test: { off: true } } });
  expect(await h.run(id)).toMatchObject({ outcome: "sent" });
  expect(h.queue(session)).toMatchObject([{ text: prompt, held: true }]);
  expect(h.items(session).at(-1)).toMatchObject({
    kind: "notice",
    text: expect.stringMatching(/could not start fresh\. .*turned off/),
  });
  expect(h.turns()).toEqual([["First"]]);
  expect(h.opened[0]!.closes).toBe(0);
});

test("a check that cannot tell is made again, and gives up after a while", async () => {
  const h = setup();
  const session = h.start();
  const id = await h.create(into(session, "fresh"));
  h.found({ state: "unknown", version: null, message: "It did not answer." });
  await h.run(id);
  expect(h.queue(session)).toMatchObject([{ text: prompt }]);
  expect(h.queue(session)[0]).not.toHaveProperty("held");
  for (let i = 0; i < 10; i++) {
    h.clock.advance(minute);
    await h.settle();
  }
  expect(h.queue(session)).toMatchObject([{ text: prompt, held: true }]);
  expect(h.turns()).toEqual([]);
});

test("queue is not returned, and an update without the field keeps what is stored", async () => {
  const h = setup();
  const [session, other] = [h.start(), h.start()];
  const id = await h.create(into(session, "queue"));
  const target = () => h.schedules.get(id).schedule.target;
  const update = async (next: Schedule["target"]) => {
    const { schedule } = await h.schedules.update({ id, target: next });
    expect(schedule.target).toEqual(target());
    return target();
  };
  expect(target()).toEqual(into(session));
  for (const way of ["steer", "fresh"] as const) {
    expect(await update(into(session, way))).toEqual(into(session, way));
    expect(await update(into(session))).toEqual(into(session, way));
    await h.schedules.update({ id, name: "Other" });
    expect(target()).toEqual(into(session, way));
    expect(await update(into(session, "queue"))).toEqual(into(session));
  }
  await update(into(session, "fresh"));
  expect(await update(into(other))).toEqual(into(other));
  expect(await update(into(session, "steer"))).toEqual(into(session, "steer"));
});
