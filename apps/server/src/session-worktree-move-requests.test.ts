import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test, vi } from "vite-plus/test";
import { Sessions } from "./sessions.ts";
import { createScratch } from "./git-move-scratch.ts";
import { pathWith, write, writeGitWrapper } from "./git-test-support.ts";
import { TestClock } from "./test-sessions.ts";
import { waitForStep } from "./worktree-test-support.ts";
import {
  env,
  failure,
  heldPresence,
  inProject,
  moveRow,
  open,
  restartMove,
  repo,
  root,
  rows,
  type Scene,
  steppedGit,
  stopScenes,
  toolsFor,
  useWorktreeScene,
  worktreeList,
} from "./session-worktrees-test-support.ts";
import { endProcessesWith } from "./test-processes.ts";

vi.setConfig({ testTimeout: 120_000 });

useWorktreeScene();

function moveNotice(scene: Scene, session: string) {
  return vi.waitFor(
    async () =>
      expect((await scene.call("timeline.fetch", { session })).items).toContainEqual(
        expect.objectContaining({
          kind: "notice",
          text: expect.stringContaining("Worktree move:"),
        }),
      ),
    { timeout: 20000 },
  );
}

async function moveCutShort(phase: "applied" | "saved") {
  const scene = await open();
  const session = await inProject(scene);
  write(repo, "a.txt", "work");
  await scene.call("sessions.send", { session, text: "begin" });
  await vi.waitFor(() => expect(scene.agent.last().turns).toEqual(["begin"]), { timeout: 20000 });
  expect(await toolsFor(scene, session).move()).toHaveProperty("text");
  await scene.call("sessions.send", { session, text: "next", delivery: "queue" });
  scene.db.exec(
    `CREATE TRIGGER interrupt BEFORE UPDATE OF phase ON worktree_moves WHEN OLD.phase='${phase}' BEGIN SELECT RAISE(ABORT,'interrupt'); END`,
  );
  scene.agent.report({ type: "turn-ended", outcome: "done" });
  await moveNotice(scene, session);
  scene.db.exec("DROP TRIGGER interrupt");
  expect(moveRow(scene)?.phase).toBe(phase);
  await stopScenes();
  return { scene, session };
}

async function fillFolder(scene: Scene) {
  const { temp, tempId } = await createScratch(join(repo, ".git"), "clear");
  mkdirSync(join(temp, "base"));
  writeFileSync(join(temp, "base-index.lock"), "part");
  const saved = JSON.parse(String(moveRow(scene)!.saved)) as object;
  scene.db
    .prepare("UPDATE worktree_moves SET saved=?")
    .run(JSON.stringify({ ...saved, temp, tempId, inventory: undefined, indexScratch: undefined }));
  return { temp, files: ["base", "base-index.lock"] };
}

const moveFolders = () =>
  readdirSync(join(repo, ".git")).filter((name) => /^whaleshark-(move|clear)-/.test(name));

async function expectFollowUpOnce(next: Scene, session: string) {
  await vi.waitFor(() => expect(next.agent.last().turns).toEqual(["next"]), { timeout: 20000 });
  const { items } = await next.call("timeline.fetch", { session });
  expect(items.filter((item) => item.kind === "user")).toMatchObject([
    { text: "begin" },
    { text: "next" },
  ]);
  expect((await next.call("sessions.queue", { session })).entries).toEqual([]);
  expect(next.agent.opened).toHaveLength(1);
}

describe("requests to move at turn end", () => {
  test.each([
    ["applied", "queued"],
    ["done", "queued"],
    ["done", "restored"],
  ] as const)(
    "restart at the %s phase of a requested move runs a %s follow-up once",
    async (phase, kind) => {
      const cleanup = "update-ref --no-deref -d";
      const steps = steppedGit([cleanup]);
      const scene = await open({ environment: steps.environment });
      const session = await inProject(scene);
      write(repo, "a.txt", "work");
      await scene.call("sessions.send", { session, text: "begin" });
      await vi.waitFor(() => expect(scene.agent.last().turns).toEqual(["begin"]));
      expect(await toolsFor(scene, session).move()).toHaveProperty("text");
      await scene.call("sessions.send", { session, text: "next", delivery: "queue" });
      const entry = (await scene.call("sessions.queue", { session })).entries[0]!.id;
      if (kind === "restored") await scene.call("sessions.unqueue", { session, entry });
      if (phase === "applied")
        scene.db.exec(
          "CREATE TRIGGER interrupt BEFORE UPDATE OF phase ON worktree_moves WHEN NEW.phase='done' BEGIN SELECT RAISE(ABORT,'interrupt'); END",
        );
      scene.agent.report({ type: "turn-ended", outcome: "done" });
      try {
        if (phase === "applied") {
          await moveNotice(scene, session);
          expect(scene.failed).toHaveLength(1);
          scene.db.exec("DROP TRIGGER interrupt");
        } else await waitForStep(steps, cleanup);
        expect(moveRow(scene)?.phase).toBe(phase);
        if (kind === "restored") await scene.call("sessions.restoreQueued", { session, entry });
        // A stop waits for a write Git has begun, so the held one ends as it would in a crash.
        const stopped = stopScenes();
        await endProcessesWith(root);
        await stopped;
        const next = await restartMove(scene);
        await vi.waitFor(() => expect(next.agent.last().turns).toEqual(["next"]));
        expect(next.agent.last().options.folder).toBe((await next.details(session)).sessionFolder);
        expect((await next.call("sessions.queue", { session })).entries).toEqual([]);
      } finally {
        steps.open(cleanup);
      }
    },
  );

  test.each(["read-tree", "checkout-index"])(
    "a follow-up runs when %s fails in the recovery of an applied move",
    async (command) => {
      const { scene, session } = await moveCutShort("applied");
      const bin = join(root, "failing");
      writeGitWrapper(bin, env, `case " $* " in *" ${command} "*) exit 1;; esac`);
      const next = await open({
        db: scene.db,
        environment: { ...env, PATH: pathWith(env, bin) },
      });
      await next.recovered;
      expect(next.logs.join("\n")).toContain("Recovery ok");
      await expectFollowUpOnce(next, session);
      expect(next.agent.last().options.folder).toBe((await next.details(session)).sessionFolder);
      expect(readFileSync(join(repo, "a.txt"), "utf8")).toBe("one\n");
      expect(moveFolders()).toEqual([]);
    },
  );

  test("a follow-up runs after a restart when a server ended while it filled the folder of an applied move", async () => {
    const { scene, session } = await moveCutShort("applied");
    const { temp, files } = await fillFolder(scene);
    const next = await restartMove(scene);
    await expectFollowUpOnce(next, session);
    expect(moveRow(next)).toBeUndefined();
    expect(readFileSync(join(repo, "a.txt"), "utf8")).toBe("one\n");
    expect(readdirSync(temp)).toEqual(files);
    expect(next.logs.join("\n")).toContain("left a temporary folder");
  });

  test("a session takes messages after a restart when a server ended while it filled the folder of an unfinished move", async () => {
    const { scene, session } = await moveCutShort("saved");
    const { temp, files } = await fillFolder(scene);
    const next = await restartMove(scene);
    expect(moveRow(next)).toBeUndefined();
    expect(worktreeList()).toEqual([repo]);
    expect(readFileSync(join(repo, "a.txt"), "utf8")).toBe("work");
    expect(readdirSync(temp)).toEqual(files);
    expect((await next.call("sessions.queue", { session })).entries).toHaveLength(1);
    await next.call("sessions.send", { session, text: "go" });
    await vi.waitFor(() => expect(next.agent.last().turns).toEqual(["go"]), { timeout: 20000 });
    next.agent.report({ type: "turn-ended", outcome: "done" });
    await vi.waitFor(() => expect(next.agent.last().turns).toEqual(["go", "next"]), {
      timeout: 20000,
    });
  });

  test("a follow-up restored during a move stays queued after rollback and restart", async () => {
    const steps = steppedGit(["branch --no-track"]);
    const scene = await open({ environment: steps.environment });
    const session = await inProject(scene);
    write(repo, "a.txt", "work");
    await scene.call("sessions.send", { session, text: "begin" });
    await vi.waitFor(() => expect(scene.agent.last().turns).toEqual(["begin"]));
    expect(await toolsFor(scene, session).move()).toHaveProperty("text");
    await scene.call("sessions.send", { session, text: "next", delivery: "queue" });
    const entry = (await scene.call("sessions.queue", { session })).entries[0]!.id;
    await scene.call("sessions.unqueue", { session, entry });
    scene.agent.report({ type: "turn-ended", outcome: "done" });
    await waitForStep(steps, "branch --no-track");
    await scene.call("sessions.restoreQueued", { session, entry });
    write(repo, "a.txt", "newer");
    steps.open("branch --no-track");
    await moveNotice(scene, session);
    expect(worktreeList()).toEqual([repo]);
    await stopScenes();
    const next = await open({ db: scene.db });
    expect((await next.call("sessions.queue", { session })).entries).toMatchObject([{ id: entry }]);
    expect(next.agent.opened).toEqual([]);
  });

  test("the last successful request runs first and resumes the same conversation for a queued follow-up", async () => {
    const scene = await open();
    const session = await inProject(scene);
    const { move } = toolsFor(scene, session);
    expect(await move()).toMatchObject({ error: expect.stringContaining("no turn") });
    write(repo, "a.txt", "work");
    await scene.call("sessions.send", { session, text: "begin" });
    await vi.waitFor(() => expect(scene.agent.last().turns).toEqual(["begin"]));
    const first = scene.agent.last();
    scene.agent.report({ type: "reference", reference: "conversation" });
    for (const branch of ["first", "last"])
      expect(await move({ branch })).toEqual({ text: '{"pending":true}' });
    expect(await move({ session })).toHaveProperty("error");
    expect(await move({ branch: "cancelled" }, AbortSignal.abort())).toHaveProperty("error");
    await scene.call("sessions.send", { session, text: "next", delivery: "queue" });
    expect(worktreeList()).toEqual([repo]);
    scene.agent.report({ type: "turn-ended", outcome: "done" });
    await expect(scene.call("sessions.send", { session, text: "racing" })).rejects.toMatchObject({
      code: "session_busy",
    });
    await vi.waitFor(() => expect(scene.agent.opened).toHaveLength(2), { timeout: 20000 });
    const details = await scene.details(session);
    expect(details.branch).toBe("last");
    expect(first.closes).toBe(1);
    expect(scene.agent.last().options).toMatchObject({
      reference: "conversation",
      folder: details.sessionFolder,
      sessionId: session,
    });
    expect(scene.agent.last().turns).toEqual(["next"]);
    const { items } = await scene.call("timeline.fetch", { session });
    expect(items.slice(-2)).toMatchObject([
      { kind: "notice", text: expect.stringContaining("last") },
      { kind: "user", text: "next" },
    ]);
    expect(await scene.call("git.status", { target: { session } })).toMatchObject({
      folder: details.sessionFolder,
    });
  });

  test.each(["failed", "clean"] as const)(
    "a %s turn or refusal leaves follow-ups alone and adds one notice",
    async (reason) => {
      const scene = await open();
      const session = await inProject(scene);
      await scene.call("sessions.send", { session, text: "begin" });
      await vi.waitFor(() => expect(scene.agent.last().turns).toHaveLength(1));
      if (reason !== "clean") write(repo, "a.txt", "work");
      expect(await toolsFor(scene, session).move()).toHaveProperty("text");
      await scene.call("sessions.send", { session, text: "queued", delivery: "queue" });
      scene.agent.report(
        reason === "failed"
          ? { type: "turn-ended", outcome: "failed", error: "failure" }
          : { type: "turn-ended", outcome: "done" },
      );
      await vi.waitFor(
        async () =>
          expect(
            (await scene.call("timeline.fetch", { session })).items.filter(
              (item) => item.kind === "notice",
            ),
          ).toHaveLength(1),
        { timeout: 10000 },
      );
      expect((await scene.data(session)).queue?.count).toBe(1);
      expect(worktreeList()).toEqual([repo]);
      expect(scene.agent.last().turns).toEqual(["begin"]);
    },
  );

  test.each(["cancel", "timeout"])(
    "%s during preflight cannot register a move on this or a later turn",
    async (reason) => {
      const preflight = "--no-replace-objects rev-parse";
      const steps = steppedGit([preflight]);
      const clock = new TestClock();
      const scene = await open({ environment: steps.environment, clock });
      const session = await inProject(scene);
      write(repo, "a.txt", "change");
      await scene.call("sessions.send", { session, text: "first" });
      await vi.waitFor(() => expect(scene.agent.last().turns).toHaveLength(1));
      const controller = new AbortController();
      const { move } = toolsFor(scene, session);
      const call = move({}, controller.signal);
      await waitForStep(steps, preflight);
      if (reason === "cancel") controller.abort();
      else {
        clock.advance(29999);
        expect(controller.signal.aborted).toBe(false);
        clock.advance(1);
      }
      expect(await call).toHaveProperty("error");
      steps.open(preflight);
      scene.agent.report({ type: "turn-ended", outcome: "done" });
      await scene.call("sessions.archive", { session, archived: true });
      expect(scene.logs.filter((line) => line.includes("session_move_to_worktree"))).toHaveLength(
        1,
      );
      expect(scene.logs.some((line) => line.startsWith("Worktree move "))).toBe(false);
      expect(scene.failed).toEqual([]);
    },
  );
});

test("a secret in a branch is refused and a supplied hint is scrubbed before the move, notice and log", async () => {
  const scene = await open();
  const session = await inProject(scene);
  const { move } = toolsFor(scene, session);
  write(repo, "a.txt", "work");
  await scene.call("sessions.send", { session, text: "begin" });
  await vi.waitFor(() => expect(scene.agent.last().turns).toHaveLength(1));
  const secret = "keepitprivate";
  const pending = scene.toolOptions
    .sessions()
    .askForSecret(session, { label: "Test", reason: null }, new AbortController().signal);
  await scene.call("sessions.answer", {
    session,
    request: (await scene.data(session)).request!.id,
    answer: { kind: "secret", value: secret },
  });
  await pending;
  const rejected = await move({ branch: "work-" + secret });
  expect(rejected).toMatchObject({ error: expect.stringContaining("invalid_input") });
  expect(await move({ hint: "work " + secret })).toHaveProperty("text");
  scene.agent.report({ type: "turn-ended", outcome: "done" });
  await vi.waitFor(
    async () =>
      expect((await scene.call("timeline.fetch", { session })).items.at(-1)).toMatchObject({
        kind: "notice",
      }),
    { timeout: 20000 },
  );
  const { branch } = await scene.details(session);
  expect(branch).toBe("whaleshark/work-secret");
  expect(
    JSON.stringify([
      rejected,
      scene.logs,
      scene.db.prepare("SELECT body FROM timeline_items").all(),
    ]),
  ).not.toContain(secret);
  expect(scene.logs.filter((line) => line.includes("session_move_to_worktree"))).toHaveLength(2);
  expect(scene.logs.filter((line) => line.startsWith("Worktree move "))).toHaveLength(1);
  expect(scene.logs.join(" ")).not.toContain(branch);
});

test("held steer entries stay held when a move starts after the turn", async () => {
  const scene = await open();
  const session = await inProject(scene);
  write(repo, "a.txt", "work");
  await scene.call("sessions.send", { session, text: "begin" });
  await vi.waitFor(() => expect(scene.agent.last().turns).toHaveLength(1));
  await scene.call("sessions.send", { session, text: "steer", delivery: "steer" });
  scene.agent.report({
    type: "message-pending",
    key: scene.agent.last().steers[0]!.key,
    pending: true,
  });
  expect(await toolsFor(scene, session).move()).toHaveProperty("text");
  scene.agent.report({ type: "turn-ended", outcome: "done" });
  await vi.waitFor(
    async () =>
      expect((await scene.call("timeline.fetch", { session })).items.at(-1)).toMatchObject({
        kind: "notice",
      }),
    { timeout: 20000 },
  );
  expect((await scene.data(session)).worktree?.state).toBe("ready");
  expect((await scene.call("sessions.queue", { session })).entries).toMatchObject([
    { kind: "follow-up", text: "steer" },
  ]);
  expect(
    scene.db.prepare("SELECT kind FROM queue_entries WHERE session_id = ?").get(session),
  ).toEqual({ kind: "held" });
  expect(scene.agent.opened).toHaveLength(1);
});

describe("move review", () => {
  test("the move scrubs a title set before a secret was given even after revoking the grant", async () => {
    const scene = await open({ grant: true });
    const session = await inProject(scene);
    const secret = "titleprivate";
    await scene.call("sessions.rename", { session, title: "task " + secret });
    write(repo, "a.txt", "draft");
    await scene.call("sessions.send", { session, text: "go" });
    await vi.waitFor(() => expect(scene.agent.last().turns).toHaveLength(1));
    const pending = scene.toolOptions
      .sessions()
      .askForSecret(session, { label: "test", reason: null }, new AbortController().signal);
    await scene.call("sessions.answer", {
      session,
      request: (await scene.data(session)).request!.id,
      answer: { kind: "secret", value: secret },
    });
    await pending;
    expect(await toolsFor(scene, session).move()).toHaveProperty("text");
    scene.agent.report({ type: "turn-ended", outcome: "done" });
    await vi.waitFor(
      async () =>
        expect((await scene.call("timeline.fetch", { session })).items.at(-1)).toMatchObject({
          kind: "notice",
        }),
      { timeout: 20000 },
    );
    const details = await scene.details(session);
    const notice = (await scene.call("timeline.fetch", { session })).items.at(-1);
    expect(JSON.stringify([details, notice, scene.logs]).includes(secret)).toBe(false);
    expect(details.branch).toBe("whaleshark/task-secret");
  });
});

describe("scheduled worktrees", () => {
  const task = {
    name: "Morning review",
    enabled: true,
    trigger: { kind: "time", time: { kind: "every", minutes: 15 } },
    prompt: "Run tests",
  } as const;

  async function finished(scene: Scene, id: string) {
    return vi.waitFor(
      async () => {
        const { runs } = await scene.call("schedules.runs", { id });
        expect(runs[0]!.outcome).not.toBe("starting");
        return runs[0]!;
      },
      { timeout: 60000 },
    );
  }

  test.each(["one-time", "rollback"])(
    "a scheduled delivery waits for a move and arrives once after %s",
    async (kind) => {
      const steps = steppedGit(["branch --no-track"]);
      const clock = new TestClock();
      const scene = await open({ clock, environment: steps.environment });
      const session = await inProject(scene);
      const at = clock.now() + 15 * 60_000;
      const {
        schedule: { id },
      } = await scene.call("schedules.create", {
        ...task,
        target: { kind: "self", session },
        trigger: { kind: "time", time: { kind: "once", at } },
      });
      write(repo, "a.txt", "pending");
      clock.advance(15 * 60_000 - 1);
      const moving = scene.call("sessions.moveToWorktree", { session });
      await waitForStep(steps, "branch --no-track");
      clock.advance(1);
      await new Promise<void>((resolve) => setImmediate(resolve));
      const held = await scene.call("schedules.runs", { id });
      const sessions = rows(scene, "sessions");
      const opened = scene.agent.opened.length;
      if (kind === "rollback") write(repo, "a.txt", "newer");
      steps.open("branch --no-track");
      if (kind === "rollback") {
        await expect(moving).rejects.toMatchObject({ code: "changed" });
        expect(worktreeList()).toEqual([repo]);
      } else await moving;
      expect(held.runs).toMatchObject([
        { outcome: "starting", dueAt: at, manual: false, endedAt: null },
      ]);
      expect(opened).toBe(0);
      expect(sessions).toHaveLength(1);
      const run = await finished(scene, id);
      expect(run).toMatchObject({ id: held.runs[0]!.id, outcome: "sent", reason: null, session });
      const expected = kind === "rollback" ? repo : (await scene.details(session)).sessionFolder;
      await vi.waitFor(() => expect(scene.agent.last().turns).toEqual([task.prompt]), {
        timeout: 10000,
      });
      expect(scene.agent.last().options.folder).toBe(expected);
      const { items } = await scene.call("timeline.fetch", { session });
      expect(items.filter((item) => item.kind === "user")).toMatchObject([
        { text: task.prompt, automaticId: id },
      ]);
      scene.agent.report({ type: "turn-ended", outcome: "done" });
      expect((await scene.call("schedules.get", { id })).schedule.nextDueAt).toBeNull();
    },
  );

  test("a person's scheduled worktree keeps the name and prompt out of every log line", async () => {
    const scene = await open();
    const name = "privatelabel";
    const {
      schedule: { id },
    } = await scene.call("schedules.create", {
      ...task,
      name,
      target: {
        kind: "new",
        project: scene.project,
        agent: "test",
        worktree: { base: { kind: "local", branch: "main" } },
      },
    });
    await scene.call("schedules.runNow", { id });
    const run = await finished(scene, id);
    expect(run.outcome).toBe("started");
    expect((await scene.data(run.session!)).worktree!.branch).toContain(name);
    expect(scene.logs).toContain(`Schedule ${id} started due at ${run.dueAt}`);
    expect(scene.logs.join("\n")).not.toContain(name);
    expect(scene.logs.join("\n")).not.toContain(task.prompt);
  });

  test("two runs make distinct branches and a lower creator mode takes effect during Git", async () => {
    const steps = steppedGit(["worktree add"]);
    const scene = await open({ environment: steps.environment });
    const creator = (
      await scene.call("sessions.start", {
        project: scene.project,
        agent: "test",
        mode: "full-access",
      })
    ).session.id;
    const sessions = scene.toolOptions.sessions();
    if (!(sessions instanceof Sessions)) throw new Error("No sessions");
    const {
      schedule: { id },
    } = await sessions.schedules!.create(
      {
        ...task,
        target: {
          kind: "new",
          project: scene.project,
          agent: "test",
          worktree: { base: { kind: "current" } },
        },
      },
      { kind: "agent", session: creator },
    );
    await scene.call("schedules.runNow", { id });
    await waitForStep(steps, "worktree add");
    expect(await failure(scene.call("schedules.runNow", { id }))).toMatchObject({ code: "busy" });
    await scene.call("sessions.setMode", { session: creator, mode: "ask" });
    steps.open("worktree add");
    const first = await finished(scene, id);
    expect(first.outcome).toBe("started");
    expect(await scene.data(first.session!)).toMatchObject({
      mode: "ask",
      startedBy: creator,
      schedule: id,
      worktree: { state: "ready" },
    });
    await scene.call("schedules.runNow", { id });
    const second = await finished(scene, id);
    expect(second.outcome).toBe("started");
    const branches = await Promise.all(
      [first, second].map(async (run) => (await scene.data(run.session!)).worktree!.branch),
    );
    expect(branches[0]).toContain("morning-review");
    expect(branches[0]).not.toBe(branches[1]);
  });

  test("a send rechecks archive after waiting, and won't send into missing or removed worktrees", async () => {
    const presence = heldPresence();
    const scene = await open({ presenceFiles: presence.files, clock: presence.clock });
    const session = await scene.start({ hint: "Scheduled" });
    const {
      schedule: { id },
    } = await scene.call("schedules.create", { ...task, target: { kind: "self", session } });
    const { folder } = await scene.details(session);
    presence.hold(true);
    await scene.call("schedules.runNow", { id });
    await vi.waitFor(() => expect(presence.waiting()).toBe(1));
    await scene.call("sessions.archive", { session, archived: true });
    presence.hold(false);
    presence.release();
    expect(await finished(scene, id)).toMatchObject({
      outcome: "skipped",
      reason: "the session is archived",
    });
    expect((await scene.data(session)).archivedAt).not.toBeNull();
    await scene.call("sessions.archive", { session, archived: false });
    rmSync(folder, { recursive: true });
    await scene.call("schedules.runNow", { id });
    expect(await finished(scene, id)).toMatchObject({
      outcome: "failed",
      reason: "worktree_missing",
    });
    await scene.checkThenRemove(session);
    await scene.call("schedules.runNow", { id });
    expect(await finished(scene, id)).toMatchObject({
      outcome: "failed",
      reason: "worktree_removed",
    });
    expect((await scene.call("schedules.get", { id })).schedule.enabled).toBe(true);
    expect(scene.agent.opened).toHaveLength(0);
  });
});
