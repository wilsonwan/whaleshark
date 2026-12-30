import { errorCode, type Terminal } from "@whaleshark/protocol";
import { expect, test, vi } from "vite-plus/test";
import { MethodError } from "./method-error.ts";
import { deliverPrompt, scheduleDelivery } from "./schedules/delivery.ts";
import { open, remoteWithClone, useWorktreeScene } from "./session-worktrees-test-support.ts";
import { sender } from "./sessions.ts";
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
    await scene.call("projects.setChoices", { project, commands: [command] });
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
    if (state === "skipped") expect(setup?.reason).toMatch(/full access/);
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
