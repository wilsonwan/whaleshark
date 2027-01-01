import { existsSync, readFileSync, writeFileSync } from "node:fs";
import * as gitRuns from "./git-run.ts";
import { git, write, commitAll, initRepository } from "./git-test-support.ts";
import { join } from "node:path";
import { errorCode, type Terminal } from "@whaleshark/protocol";
import { expect, test, vi } from "vite-plus/test";
import { goOnAfterMs } from "./cut-off.ts";
import { git } from "./git-test-support.ts";
import { MethodError } from "./method-error.ts";
import { deliverPrompt, scheduleDelivery } from "./schedules/delivery.ts";
import {
  env,
  open,
  env,
  root,
  hook,
  remoteWithClone,
  repo,
  stopScenes,
  useWorktreeScene,
  worktreeId,
} from "./session-worktrees-test-support.ts";
import { sender } from "./sessions.ts";
import { TestClock } from "./test-sessions.ts";
import { Terminals } from "./terminals/terminals.ts";
import * as copying from "./worktree-copy.ts";

useWorktreeScene();

const command = {
  name: "Install",
  line: "make install",
  setup: true,
  page: "http://localhost:3000/",
};

test("a delayed terminal launch cannot hold the first turn or roll back a ready worktree", async () => {
  let rejectLaunch!: (error: MethodError) => void;
  const gate = new Promise<Terminal>((_resolve, reject) => {
    rejectLaunch = reject;
  });
  const create = vi.spyOn(Terminals.prototype, "create").mockReturnValue(gate);
  const scene = await open();
  const project = scene.project;
  const unconfigured = await scene.start({ branch: "before" });
  expect(await scene.call("sessions.worktreeSetup", { session: unconfigured })).toEqual({
    setup: null,
  });
  await scene.call("projects.setChoices", { project, commands: [command] });
  const session = await scene.start({ branch: "new" });
  const tree = await scene.details(session);
  const snapshot = async () => (await scene.call("sessions.worktreeSetup", { session })).setup!;
  expect(create).toHaveBeenCalledExactlyOnceWith(
    { session },
    expect.anything(),
    "user",
    expect.any(AbortSignal),
    undefined,
    { name: command.name, line: command.line },
    expect.any(Function),
  );
  expect((await snapshot()).steps).toMatchObject([
    { kind: "fetch", state: "skipped" },
    { kind: "checkout", state: "succeeded", elapsedMs: expect.any(Number) },
    { kind: "copy", state: "succeeded", elapsedMs: expect.any(Number) },
    { kind: "submodules", state: "skipped" },
    { kind: "setup", state: "running" },
    { kind: "agent", state: "pending" },
  ]);
  await scene.turnDone(session, "first");
  expect(scene.agent.opened[0]?.options.folder).toBe(tree.sessionFolder);
  expect((await snapshot()).steps.at(-1)).toMatchObject({ kind: "agent", state: "succeeded" });
  rejectLaunch(new MethodError(errorCode.tooManyTerminals, "No terminal available."));
  await vi.waitFor(async () =>
    expect(await snapshot()).toMatchObject({
      state: "failed",
      reason: "No terminal available.",
    }),
  );
  await scene.turnDone(session, "next");
  expect(scene.agent.last().turns).toEqual(["first", "next"]);
  expect(await scene.details(session)).toEqual(tree);
  expect(create).toHaveBeenCalledTimes(1);
  expect(scene.failed).toEqual([]);
});

function heldSetup(run?: (line: string) => void) {
  let release!: (code: number) => void;
  const terminals: Terminal[] = [];
  vi.spyOn(Terminals.prototype, "list").mockImplementation(() => terminals);
  const create = vi.spyOn(Terminals.prototype, "create").mockImplementation(
    (target, size, startedBy, signal, _job, setup) =>
      new Promise<Terminal>((resolve, reject) => {
        run?.(setup!.line);
        signal?.addEventListener("abort", () => reject(signal.reason));
        release = (code) => {
          const terminal: Terminal = {
            id: "term-" + (terminals.length + 1),
            target,
            name: setup!.name,
            command: setup,
            title: null,
            folder: "/work",
            startedBy,
            ...size,
            state: "exited",
            offset: 0,
            agentInputAt: null,
            createdAt: 0,
            exit: { code, signal: null },
          };
          terminals.push(terminal);
          resolve(terminal);
        };
      }),
  );
  return { create, exit: (code: number) => release(code) };
}

test.each(["failed", "cancelled"])(
  "a %s setup keeps the first turn for a new approved attempt",
  async (state) => {
    const scene = await open();
    const { call, project, agent } = scene;
    const terminals = heldSetup();
    await call("projects.setChoices", { project, commands: [{ ...command, waitForSetup: true }] });
    const session = await scene.start({ branch: "retry" });
    const snapshot = async () => (await call("sessions.worktreeSetup", { session })).setup!;
    const first = { session, attempt: (await snapshot()).attempt };
    await call("sessions.send", { session, text: "first" });
    if (state === "failed") terminals.exit(3);
    else await call("sessions.cancelWorktreeSetup", first);
    expect((await snapshot()).state).toBe(state);
    expect((await snapshot()).steps.at(-1)?.state).toBe("pending");
    expect(agent.opened).toEqual([]);
    await expect(call("sessions.send", { session, text: "later" })).rejects.toMatchObject({
      code: errorCode.sessionBusy,
    });
    const corrected = { ...command, line: "make ready", waitForSetup: false };
    await call("projects.setChoices", { project, commands: [corrected] });
    const next = (await call("sessions.retryWorktreeSetup", first)).setup!;
    expect(next.attempt).not.toBe(first.attempt);
    expect(next.waitForSetup).toBe(true);
    expect(next.command.line).toBe(corrected.line);
    expect(terminals.create).toHaveBeenCalledTimes(2);
    await expect(call("sessions.cancelWorktreeSetup", first)).rejects.toMatchObject({
      code: errorCode.conflict,
    });
    expect(agent.opened).toEqual([]);
    terminals.exit(0);
    await vi.waitFor(() => expect(agent.opened[0]?.turns).toEqual(["first"]));
    expect((await snapshot()).steps.at(-1)?.state).toBe("succeeded");
    expect(agent.opened).toHaveLength(1);
    agent.report({ type: "turn-ended", outcome: "done" });
    expect(scene.failed).toEqual([]);
  },
);

test("Retry after a cache cleanup still runs setup for a held message and sends it", async () => {
  const scene = await open();
  const { call, project, agent } = scene;
  const terminals = heldSetup();
  await call("projects.setChoices", { project, commands: [{ ...command, waitForSetup: true }] });
  const session = await scene.start({ branch: "cleaned" });
  const snapshot = async () => (await call("sessions.worktreeSetup", { session })).setup!;
  const first = { session, attempt: (await snapshot()).attempt };
  terminals.exit(3);
  await vi.waitFor(async () => expect((await snapshot()).state).toBe("failed"));
  scene.db
    .prepare("INSERT INTO worktree_cache_cleanups(session,worktree,cleanup) VALUES (?,?,?)")
    .run(session, worktreeId(scene, session), "cleanup-1");
  await call("sessions.send", { session, text: "first" });
  expect(agent.opened).toEqual([]);
  const next = (await call("sessions.retryWorktreeSetup", first)).setup!;
  expect(next).toMatchObject({ cacheCleanup: "cleanup-1", fromStart: true, waitForSetup: true });
  expect(next.steps.at(-1)).toEqual({ kind: "agent", state: "pending" });
  expect((await call("sessions.worktreeSetup", { session })).pendingCleanup).toBeUndefined();
  terminals.exit(0);
  await vi.waitFor(() => expect(agent.opened[0]?.turns).toEqual(["first"]));
  expect((await snapshot()).steps.at(-1)?.state).toBe("succeeded");
  agent.report({ type: "turn-ended", outcome: "done" });
  expect(scene.failed).toEqual([]);
});

test("a restart keeps the waiting message and its attachment without repeating an uncertain setup", async () => {
  const scene = await open();
  const terminals = heldSetup();
  const { project, db } = scene;
  await scene.call("projects.setChoices", {
    project,
    commands: [{ ...command, waitForSetup: true }],
  });
  const session = await scene.start({ branch: "restart" });
  const [file] = await scene.toolOptions.conversation!().attachments.copy([join(repo, "a.txt")], {
    signal: new AbortController().signal,
    scrub: (text) => text,
    check: () => {},
    deadline: scene.clock.now() + 60_000,
  });
  await scene.call("sessions.send", { session, text: "first", attachments: [file!.id] });
  expect((await scene.call("timeline.fetch", { session })).items).toMatchObject([
    { kind: "user", text: "first", attachments: [file] },
  ]);
  await stopScenes();
  const clock = new TestClock();
  const back = await open({ db, clock });
  clock.advance(goOnAfterMs);
  await vi.waitFor(async () => expect((await back.data(session)).state).toBe("working"));
  const { setup } = await back.call("sessions.worktreeSetup", { session });
  expect(setup).toMatchObject({ state: "failed", waitForSetup: true });
  expect(setup?.steps.at(-1)?.state).toBe("pending");
  expect(terminals.create).toHaveBeenCalledTimes(1);
  expect(back.agent.opened).toEqual([]);
  await back.call("sessions.retryWorktreeSetup", { session, attempt: setup!.attempt });
  terminals.exit(0);
  await vi.waitFor(() => expect(back.agent.opened[0]?.turns).toEqual(["first"]));
  expect(back.agent.last().turnAttachments).toMatchObject([[{ name: "a.txt" }]]);
  back.agent.report({ type: "turn-ended", outcome: "done" });
  expect(back.failed).toEqual([]);
});

test.each(["before send", "after send", "after stop", "after a new turn"] as const)(
  "waiting respects the current turn when setup finishes %s",
  async (order) => {
    const clock = new TestClock();
    const scene = await open({ clock });
    const { call, project, agent } = scene;
    await call("projects.setChoices", { project, commands: [{ ...command, waitForSetup: true }] });
    const terminals = heldSetup();
    const session = await scene.start({ branch: "waiting" });
    const snapshot = async () => (await call("sessions.worktreeSetup", { session })).setup!;
    const finish = async () => {
      terminals.exit(0);
      await vi.waitFor(async () => expect((await snapshot()).state).toBe("succeeded"));
    };
    if (order === "before send") await finish();
    await call("sessions.send", { session, text: "first" });
    if (order !== "before send") {
      clock.jump(15_000);
      expect((await snapshot()).steps.at(-1)).toEqual({ kind: "agent", state: "pending" });
      expect(agent.opened).toEqual([]);
      if (order === "after send")
        await call("sessions.send", { session, text: "second", delivery: "queue" });
      else {
        await call("sessions.stop", { session });
        if (order === "after a new turn") {
          await call("sessions.send", { session, text: "replacement" });
          expect((await snapshot()).steps.at(-1)?.state).toBe("pending");
          expect(agent.opened).toEqual([]);
        }
      }
      await finish();
    }
    if (order === "after stop") {
      expect(agent.opened).toEqual([]);
      expect((await snapshot()).steps.at(-1)?.state).toBe("cancelled");
      return;
    }
    const expected = order === "after a new turn" ? "replacement" : "first";
    await vi.waitFor(() => expect(agent.opened[0]?.turns).toEqual([expected]));
    expect((await snapshot()).steps.at(-1)).toEqual({
      kind: "agent",
      state: "succeeded",
      elapsedMs: 0,
    });
    agent.report({ type: "turn-ended", outcome: "done" });
    if (order === "after send") {
      await vi.waitFor(() => expect(agent.last().turns).toEqual(["first", "second"]));
      agent.report({ type: "turn-ended", outcome: "done" });
    }
    expect(agent.opened).toHaveLength(1);
    expect(scene.failed).toEqual([]);
  },
);

test.each([
  ["ask", "full-access", "skipped"],
  ["full-access", "ask", "skipped"],
  ["full-access", "full-access", "failed"],
] as const)(
  "scheduled starts respect both the creator's %s mode and the saved %s limit",
  async (mode, ceiling, state) => {
    const create = vi
      .spyOn(Terminals.prototype, "create")
      .mockRejectedValue(new MethodError(errorCode.tooManyTerminals, "No terminal available."));
    const scene = await open();
    const project = scene.project;
    await scene.call("projects.setChoices", {
      project,
      commands: [{ ...command, waitForSetup: true }],
    });
    const { session: caller } = await scene.call("sessions.start", {
      project,
      agent: "test",
      mode,
    });
    const signal = new AbortController().signal;
    const created = vi.fn();
    const from = {
      [sender]: { session: caller.id, signal, ceiling },
      [scheduleDelivery]: { signal, created, accepted: () => {} },
    };
    const { session } = await scene.toolOptions.conversation!().start({
      project,
      agent: "test",
      mode: "ask",
      ...from,
      worktree: { base: { kind: "current" }, branch: "scheduled" },
    });
    expect(created).toHaveBeenCalledWith(session.id);
    const { setup } = await scene.call("sessions.worktreeSetup", { session: session.id });
    expect(setup?.state).toBe(state);
    if (state === "skipped") {
      expect(setup?.reason).toMatch(/full access/);
      await scene.turnDone(session.id, "first");
    }
    expect(create).toHaveBeenCalledTimes(state === "skipped" ? 0 : 1);
    expect((await scene.details(session.id)).state).toBe("ready");
  },
);

test("only requested fetches are timed and an empty copy list is skipped", async () => {
  remoteWithClone();
  const scene = await open();
  const project = scene.project;
  await scene.call("projects.setWorktreeSettings", { project, copyIgnored: [] });
  await scene.call("projects.setChoices", { project, commands: [command] });
  const create = vi
    .spyOn(Terminals.prototype, "create")
    .mockRejectedValue(new MethodError(errorCode.tooManyTerminals, "No terminal available."));
  for (const fetch of [true, false]) {
    const session = await scene.start({
      base: { kind: "remote", remote: "origin", branch: "main", fetch },
      branch: fetch ? "fresh" : "local",
    });
    const { setup } = await scene.call("sessions.worktreeSetup", { session });
    expect(setup?.steps[0]).toMatchObject(
      fetch
        ? { kind: "fetch", state: "succeeded", elapsedMs: expect.any(Number) }
        : { kind: "fetch", state: "skipped" },
    );
    expect(setup?.steps[2]).toMatchObject({ kind: "copy", state: "skipped" });
    expect(setup?.steps[2]?.elapsedMs).toBeUndefined();
  }
  expect(create).toHaveBeenCalledTimes(2);
});

test.each([
  ["files", /file count limit/],
  ["bytes", /byte limit/],
  ["time", /time limit/],
] as const)(
  "a partial copy at the %s limit reports why it stopped and still launches setup",
  async (limit, reason) => {
    const scene = await open();
    await scene.call("projects.setChoices", { project: scene.project, commands: [command] });
    const create = vi.spyOn(Terminals.prototype, "create").mockRejectedValue(new Error());
    vi.spyOn(copying, "copyIgnored").mockResolvedValueOnce({
      files: 1,
      bytes: 9,
      skipped: [],
      skippedCount: 0,
      limit,
    });
    const session = await scene.start({ branch: "partial" });
    const { setup } = await scene.call("sessions.worktreeSetup", { session });
    expect(setup?.steps[2]).toMatchObject({
      kind: "copy",
      state: "failed",
      elapsedMs: expect.any(Number),
      reason: expect.stringMatching(reason),
    });
    expect(create).toHaveBeenCalledOnce();
    expect((await scene.details(session)).state).toBe("ready");
  },
);

test("the copy step distinguishes unreadable, skipped and missing matches", async () => {
  const scene = await open();
  const project = scene.project;
  await scene.call("projects.setChoices", { project, commands: [command] });
  vi.spyOn(Terminals.prototype, "create").mockRejectedValue(new Error());
  const copy = copying.copyIgnored;
  vi.spyOn(copying, "copyIgnored").mockImplementationOnce((options) =>
    copy({ ...options, ignored: () => Promise.reject(new Error("Cannot check ignored files")) }),
  );
  const step = async (branch: string) => {
    const session = await scene.start({ branch });
    return (await scene.call("sessions.worktreeSetup", { session })).setup?.steps[2];
  };
  expect(await step("unreadable")).toMatchObject({
    kind: "copy",
    state: "failed",
    reason: expect.stringMatching(/could not be read or written/),
  });
  await scene.call("projects.setWorktreeSettings", { project, copyIgnored: ["a.txt"] });
  expect(await step("tracked")).toMatchObject({
    state: "skipped",
    reason: expect.stringMatching(/Matching paths were skipped/),
  });
  await scene.call("projects.setWorktreeSettings", { project, copyIgnored: [".missing"] });
  expect(await step("missing")).toMatchObject({
    kind: "copy",
    state: "skipped",
    reason: expect.stringMatching(/No matching files/),
  });
});

test("a restored worktree holds the message when the new setup requires waiting", async () => {
  const scene = await open();
  const { call, project, agent } = scene;
  const session = await scene.start({ branch: "restore" });
  const { folder } = await scene.details(session);
  git(env, repo, "worktree", "remove", folder);
  const terminals = heldSetup();
  await call("projects.setChoices", { project, commands: [{ ...command, waitForSetup: true }] });
  await call("sessions.send", { session, text: "continue" }, ["worktree-restore"]);
  const { setup } = await call("sessions.worktreeSetup", { session });
  expect(setup?.steps.at(-1)).toMatchObject({ kind: "agent", state: "pending" });
  expect(agent.opened).toEqual([]);
  terminals.exit(0);
  await vi.waitFor(() => expect(agent.opened[0]?.turns).toEqual(["continue"]));
  expect(terminals.create).toHaveBeenCalledTimes(1);
});

test("a restoration starts the current approved command once and a failed attempt can be retried", async () => {
  const scene = await open();
  const project = scene.project;
  const create = vi
    .spyOn(Terminals.prototype, "create")
    .mockRejectedValue(new MethodError(errorCode.tooManyTerminals, "No terminal available."));
  await scene.call("projects.setChoices", { project, commands: [command] });
  const session = await scene.start({ branch: "again" });
  const { folder } = await scene.details(session);
  const setup = async () => (await scene.call("sessions.worktreeSetup", { session })).setup!;
  const original = await setup();
  git(env, repo, "worktree", "remove", folder);
  const line = "pwd";
  await scene.call("projects.setChoices", { project, commands: [{ ...command, line }] });
  const send = () =>
    scene.call(
      "sessions.send",
      { session, text: "work", key: "14544df6-a590-4814-b093-a14c928f8b35" },
      ["worktree-restore"],
    );
  await Promise.all([send(), send()]);
  await vi.waitFor(() => expect(scene.agent.last().turns).toEqual(["work"]));
  const restored = await setup();
  expect(restored.attempt).not.toBe(original.attempt);
  expect(restored).toMatchObject({
    state: "failed",
    command: { line },
    reason: "No terminal available.",
  });
  expect(restored.steps.at(-1)).toMatchObject({ kind: "agent", state: "succeeded" });
  expect(create).toHaveBeenCalledTimes(2);
  await scene.call("sessions.retryWorktreeSetup", { session, attempt: restored.attempt });
  expect((await setup()).attempt).not.toBe(restored.attempt);
  expect(create).toHaveBeenCalledTimes(3);
  expect(scene.agent.last().turns).toEqual(["work"]);
});

test("a refused checkout and an ordinary session never reach setup", async () => {
  const scene = await open();
  const project = scene.project;
  const create = vi.spyOn(Terminals.prototype, "create");
  await scene.call("projects.setChoices", { project, commands: [command] });
  await expect(scene.start({ branch: "main" })).rejects.toMatchObject({
    code: errorCode.branchExists,
  });
  const { session } = await scene.call("sessions.start", { project, agent: "test" });
  expect(await scene.call("sessions.worktreeSetup", { session: session.id })).toEqual({
    setup: null,
  });
  expect(create).not.toHaveBeenCalled();
  expect(scene.db.prepare("SELECT * FROM worktree_setup_attempts").all()).toEqual([]);
});

test("a person's scheduled worktree runs approved setup even with a restricted target agent", async () => {
  const scene = await open();
  const project = scene.project;
  const create = vi
    .spyOn(Terminals.prototype, "create")
    .mockRejectedValue(new MethodError(errorCode.tooManyTerminals, "No terminal available."));
  await scene.call("projects.setChoices", { project, commands: [command] });
  const signal = new AbortController().signal;
  let session = "";
  const created = (id: string) => {
    session = id;
  };
  const accepted = vi.fn();
  await deliverPrompt(
    scene.delivery,
    { [scheduleDelivery]: { signal, created, accepted } },
    { project, agent: "test", mode: "ask", worktree: { base: { kind: "current" } } },
    "scheduled message",
  );
  expect(accepted).toHaveBeenCalledTimes(1);
  expect(create).toHaveBeenCalledTimes(1);
  const { setup } = await scene.call("sessions.worktreeSetup", { session });
  expect(setup).toMatchObject({ state: "failed", reason: "No terminal available." });
  await vi.waitFor(() => expect(scene.agent.opened[0]?.turns).toEqual(["scheduled message"]));
  scene.agent.report({ type: "turn-ended", outcome: "done" });
  await vi.waitFor(async () => expect((await scene.data(session)).state).toBe("done"));
});

test("repository setup waits for approval and checks the root definition again on retry", async () => {
  const scene = await open();
  const { call, project } = scene;
  const fake = heldSetup();
  const file = join(repo, "whaleshark.json");
  const proposed = { ...command, waitForSetup: true };
  writeFileSync(file, JSON.stringify({ commands: [proposed] }));
  const skipped = await scene.start({ branch: "without-approval" });
  expect((await call("sessions.worktreeSetup", { session: skipped })).setup).toMatchObject({
    state: "skipped",
    reason: expect.stringContaining("approval"),
  });
  await scene.turnDone(skipped, "proceed");
  expect(fake.create).not.toHaveBeenCalled();
  await call("projects.reviewRepositoryCommand", { project, command: proposed, allow: true });
  expect(fake.create).not.toHaveBeenCalled();
  const session = await scene.start({ branch: "after-approval" });
  const setup = (await call("sessions.worktreeSetup", { session })).setup!;
  expect(setup).toMatchObject({ state: "running", waitForSetup: true });
  const check = fake.create.mock.calls[0]![6] as (folder: string) => void;
  const { sessionFolder } = await scene.details(session);
  expect(() => check(sessionFolder)).not.toThrow();
  writeFileSync(file, JSON.stringify({ commands: [command] }));
  expect(() => check(sessionFolder)).toThrow(/approval/);
  await call("projects.reviewRepositoryCommand", { project, command, allow: true });
  expect(() => check(sessionFolder)).toThrow(/approval/);
  writeFileSync(file, JSON.stringify({ commands: [proposed] }));
  fake.exit(1);
  await expect(
    call("sessions.retryWorktreeSetup", { session, attempt: setup.attempt }),
  ).rejects.toMatchObject({ code: errorCode.notAllowed });
  await call("projects.reviewRepositoryCommand", { project, command: proposed, allow: true });
  await call("projects.reviewRepositoryCommand", { project, command: proposed, allow: false });
  await expect(
    call("sessions.retryWorktreeSetup", { session, attempt: setup.attempt }),
  ).rejects.toMatchObject({ code: errorCode.notAllowed });
  expect(fake.create).toHaveBeenCalledTimes(1);
});

test("revoking while a setup terminal opens skips setup and releases the waiting turn", async () => {
  const scene = await open();
  const { project, call, agent } = scene;
  const proposed = { ...command, waitForSetup: true };
  writeFileSync(join(repo, "whaleshark.json"), JSON.stringify({ commands: [proposed] }));
  await call("projects.reviewRepositoryCommand", { project, command: proposed, allow: true });
  let finish!: (folder: string) => void;
  vi.spyOn(Terminals.prototype, "create").mockImplementation(async (...args) => {
    const folder = await new Promise<string>((resolve) => {
      finish = resolve;
    });
    (args[6] as (folder: string) => void)(folder);
    throw new Error("The launch should have been refused.");
  });
  const session = await scene.start({ branch: "late" });
  await call("sessions.send", { session, text: "first" });
  expect(agent.opened).toEqual([]);
  await call("projects.reviewRepositoryCommand", { project, command: proposed, allow: false });
  finish((await scene.details(session)).sessionFolder);
  await vi.waitFor(() => expect(agent.opened[0]?.turns).toEqual(["first"]));
  expect((await call("sessions.worktreeSetup", { session })).setup).toMatchObject({
    state: "skipped",
    reason: expect.stringContaining("approval"),
  });
  agent.report({ type: "turn-ended", outcome: "done" });
});

test.each([
  [true, true],
  [false, true],
  [true, false],
  [false, false],
] as const)(
  "only Send starts approved setup once with waiting set to %s and a checkout hook set to %s",
  async (waitForSetup, withHook) => {
    const clock = new TestClock();
    const make = gitRuns.gitRunner;
    vi.spyOn(gitRuns, "gitRunner").mockImplementation((options) => {
      const run = make(options);
      return async (command) => {
        const result = await run(command);
        if (command.args.includes("worktree") && command.args.includes("add"))
          clock.advance(command.args.includes("--detach") ? 1240 : 850);
        return result;
      };
    });
    const scene = await open({ clock });
    const { call, project } = scene;
    const features = ["worktree-preparation"];
    await call("settings.update", { prepareWorktrees: true }, features);
    const evidence = join(root, "started");
    const hookLog = join(root, "hook");
    const commit = git(env, repo, "rev-parse", "HEAD").trim();
    const expectedHook = `${"0".repeat(commit.length)} ${commit} 1\nprepared\n`;
    const line = `git config --file '${evidence}' --add setup.ran yes`;
    const terminals = heldSetup((requested) => {
      expect(requested).toBe(line);
      if (withHook) expect(readFileSync(hookLog, "utf8")).toBe(expectedHook);
      git(env, repo, "config", "--file", evidence, "--add", "setup.ran", "yes");
    });
    await call("projects.setChoices", { project, commands: [{ ...command, line, waitForSetup }] });
    if (withHook)
      hook(
        "post-checkout",
        `echo "$@" >> '${hookLog}'
git branch --show-current >> '${hookLog}'`,
      );
    const preparation = crypto.randomUUID();
    const base = { kind: "current" } as const;
    const prepare = () => call("worktrees.prepare", { project, base, preparation }, features);
    expect(await prepare()).toEqual({ accepted: true });
    if (withHook) {
      await vi.waitFor(async () => expect(await prepare()).toEqual({ accepted: false }));
      expect(git(env, repo, "worktree", "list")).not.toContain(".prepare-");
    } else {
      await vi.waitFor(() => expect(git(env, repo, "worktree", "list")).toContain(".prepare-"));
    }
    expect(existsSync(hookLog)).toBe(false);
    expect(existsSync(evidence)).toBe(false);
    expect(terminals.create).not.toHaveBeenCalled();
    const {
      session: { id: session },
    } = await call(
      "sessions.start",
      { project, agent: "test", worktree: { base, branch: "prepared", preparation } },
      features,
    );
    expect(git(env, repo, "config", "--file", evidence, "--get-all", "setup.ran").trim()).toBe(
      "yes",
    );
    if (withHook) expect(readFileSync(hookLog, "utf8")).toBe(expectedHook);
    const { setup } = await call("sessions.worktreeSetup", { session });
    expect(setup?.waitForSetup).toBe(waitForSetup);
    expect(setup?.steps[1]).toMatchObject({
      kind: "checkout",
      state: "succeeded",
      elapsedMs: withHook ? 850 : 1240,
    });
    await call("sessions.send", { session, text: "first" });
    if (waitForSetup) expect(scene.agent.opened).toEqual([]);
    else await vi.waitFor(() => expect(scene.agent.opened[0]?.turns).toEqual(["first"]));
    terminals.exit(0);
    await vi.waitFor(() => expect(scene.agent.opened[0]?.turns).toEqual(["first"]));
    expect(terminals.create).toHaveBeenCalledOnce();
    scene.agent.report({ type: "turn-ended", outcome: "done" });
  },
);

test.each(["repository", "linked worktrees"])(
  "an external checkout filter for %s leaves preparation to the ordinary start",
  async (scope) => {
    write(repo, ".gitattributes", "*.txt filter=demo\n");
    commitAll(env, repo);
    const evidence = join(root, "filter");
    const config = join(root, "linked-config");
    if (scope === "linked worktrees")
      git(env, repo, "config", "--global", `includeIf.gitdir:${repo}/.git/worktrees/.path`, config);
    git(
      env,
      repo,
      "config",
      ...(scope === "repository" ? [] : ["--file", config]),
      "filter.demo.smudge",
      `echo ran >> '${evidence}'; cat`,
    );
    const { call, project } = await open();
    const features = ["worktree-preparation"];
    await call("settings.update", { prepareWorktrees: true }, features);
    const request = {
      project,
      preparation: crypto.randomUUID(),
      base: { kind: "current" } as const,
    };
    expect(await call("worktrees.prepare", request, features)).toEqual({ accepted: true });
    await vi.waitFor(async () =>
      expect(await call("worktrees.prepare", request, features)).toEqual({ accepted: false }),
    );
    await vi.waitFor(() => expect(git(env, repo, "worktree", "list")).not.toContain(".prepare-"));
    expect(existsSync(evidence)).toBe(false);
    await call(
      "sessions.start",
      {
        project,
        agent: "test",
        worktree: { base: request.base, preparation: request.preparation, branch: "filtered" },
      },
      features,
    );
    expect(readFileSync(evidence, "utf8").trim()).toBe("ran");
  },
);

test("a checkout hook can use Git in a subfolder and another repository after preparation", async () => {
  write(repo, "sub/tracked", "tracked");
  commitAll(env, repo);
  const other = join(root, "other");
  initRepository(env, other);
  git(env, other, "config", "project.name", "other");
  git(env, repo, "config", "project.name", "original");
  const scene = await open();
  const { call, project } = scene;
  const features = ["worktree-preparation"];
  const preparation = crypto.randomUUID();
  const base = { kind: "current" } as const;
  await call("settings.update", { prepareWorktrees: true }, features);
  await call("worktrees.prepare", { project, base, preparation }, features);
  await vi.waitFor(() => expect(git(env, repo, "worktree", "list")).toContain(".prepare-"));

  hook(
    "post-checkout",
    `cd sub || exit 1
{
  git rev-parse --show-toplevel
  git ls-files --error-unmatch tracked
  git -C '${other}' config project.name
} >> ../hook-result`,
  );
  const ordinary = await scene.start({ branch: "ordinary" });
  const { session } = await call(
    "sessions.start",
    { project, agent: "test", worktree: { base, preparation, branch: "prepared" } },
    features,
  );
  await vi.waitFor(() => expect(git(env, repo, "worktree", "list")).not.toContain(".prepare-"));
  for (const id of [ordinary, session.id]) {
    const { folder } = await scene.details(id);
    expect(readFileSync(join(folder, "hook-result"), "utf8")).toBe(`${folder}\ntracked\nother\n`);
  }
});

test("a failing post-checkout hook stops a prepared start before setup", async () => {
  const scene = await open();
  const { call, project } = scene;
  const features = ["worktree-preparation"];
  await call("settings.update", { prepareWorktrees: true }, features);
  await call("projects.setChoices", { project, commands: [command] });
  const terminals = heldSetup();
  const preparation = crypto.randomUUID();
  const base = { kind: "current" } as const;
  await call("worktrees.prepare", { project, base, preparation }, features);
  await vi.waitFor(() => expect(git(env, repo, "worktree", "list")).toContain(".prepare-"));
  hook("post-checkout", "echo 'checkout refused' >&2\nexit 3");
  await expect(
    call(
      "sessions.start",
      { project, agent: "test", worktree: { base, preparation, branch: "refused" } },
      features,
    ),
  ).rejects.toMatchObject({ code: errorCode.gitFailed });
  expect(terminals.create).not.toHaveBeenCalled();
  expect(git(env, repo, "branch", "--list", "refused")).toBe("");
  expect(git(env, repo, "worktree", "list")).not.toContain("refused");
  await vi.waitFor(() =>
    expect(git(env, repo, "worktree", "list").trim().split("\n")).toHaveLength(1),
  );
});
