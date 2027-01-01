import {
  chmodSync,
  existsSync,
  readdirSync,
  statSync,
  mkdirSync,
  renameSync,
  symlinkSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { basename, join } from "node:path";
import { missionNamesFeature, sessionFolderMoveFeature } from "@whaleshark/protocol";
import { expect, test, vi } from "vite-plus/test";
import { testAdapter } from "./test-sessions.ts";
import { git, initRepository } from "./git-test-support.ts";
import * as presence from "./worktree-presence.ts";
import {
  dataDir,
  head,
  open,
  stopScenes,
  root,
  repo,
  env,
  useWorktreeScene,
  inProject,
  type Scene,
} from "./session-worktrees-test-support.ts";

useWorktreeScene();

async function savedTurn(scene: Scene, session: string) {
  await scene.turnDone(session);
  scene.agent.report({ type: "reference", reference: `saved-${session}` });
}

const move = (scene: Scene, session: string, project: string, destination: string) =>
  scene.call("sessions.moveToFolder", { session, project, destination }, [
    sessionFolderMoveFeature,
  ]);

test("moving a session changes its next turn, keeps history and publishes the private folder first", async () => {
  const scene = await open();
  const session = await inProject(scene);
  const sibling = await inProject(scene);
  const path = join(root, "other");
  mkdirSync(path);
  const other = await scene.add(path);
  const neighbor = await inProject(scene, other);
  await savedTurn(scene, session);
  const before = await scene.call("timeline.fetch", { session });
  const watchers = [[], []].map(() => {
    const updates: string[] = [];
    scene.directory.subscribe(undefined, ({ entities }) => {
      for (const e of entities) {
        if (e.kind === "project") updates.push(e.id);
        if (e.kind === "session" && e.id === session) updates.push("in " + e.data.project);
      }
    });
    return updates;
  });
  expect(await move(scene, session, scene.project, other)).toEqual({ project: other });
  expect(await scene.call("timeline.fetch", { session })).toEqual(before);
  await scene.turnDone(session, "next");
  expect(scene.agent.last().options).toMatchObject({ folder: path, reference: "saved-" + session });
  expect(scene.agent.last().options.movedFrom?.(repo)).toBe(true);
  await scene.turnDone(neighbor);
  expect(scene.agent.last().options.movedFrom?.(repo)).toBe(false);
  const { project: fresh } = await move(scene, session, other, "no-folder");
  const folder = join(dataDir, "without-folder", fresh);
  expect(readdirSync(folder)).toEqual([]);
  for (const changes of watchers) {
    expect(changes).toContain("in " + other);
    expect(changes.slice(-2)).toEqual([fresh, "in " + fresh]);
  }
  await expect(move(scene, sibling, scene.project, fresh)).rejects.toThrow(/available folder/);
  await stopScenes();
  const reopened = await open({ db: scene.db });
  await reopened.call("projects.setTrust", { project: fresh, trust: "trusted" });
  await reopened.turnDone(session, "private");
  expect(reopened.agent.last().options).toMatchObject({ folder, reference: "saved-" + session });
  expect(reopened.agent.last().options.movedFrom?.(path)).toBe(true);
  writeFileSync(join(folder, "keep"), "left behind");
  await move(reopened, session, fresh, scene.project);
  expect(readFileSync(join(folder, "keep"), "utf8")).toBe("left behind");
  await reopened.turnDone(session, "back");
  expect(reopened.agent.last().options.folder).toBe(repo);
  expect((await reopened.data(sibling)).project).toBe(scene.project);
  expect((await reopened.data(neighbor)).project).toBe(other);
});

test("an unavailable destination, stale source, busy agent and failed write leave the binding usable", async () => {
  const scene = await open();
  const session = await inProject(scene);
  const path = join(root, "target");
  mkdirSync(path);
  const other = await scene.add(path);
  const run = () => move(scene, session, scene.project, other);
  await expect(
    scene.call("sessions.moveToFolder", { session, project: scene.project, destination: other }),
  ).rejects.toMatchObject({ code: "unsupported" });
  await expect(move(scene, session, other, scene.project)).rejects.toThrow(/own/);
  await scene.call("projects.setArchived", { id: other, archived: true });
  await expect(run()).rejects.toThrow(/available folder/);
  await scene.call("projects.setArchived", { id: other, archived: false });
  renameSync(path, path + "-away");
  await expect(run()).rejects.toThrow(/available folder/);
  renameSync(path + "-away", path);
  await scene.call("sessions.send", { session, text: "work" });
  await vi.waitFor(() => expect(scene.agent.last().turns).toEqual(["work"]));
  await expect(run()).rejects.toThrow();
  scene.agent.report({ type: "reference", reference: "saved" });
  scene.agent.report({ type: "turn-ended", outcome: "done" });
  scene.agent.report({ type: "background-files", running: true });
  await expect(run()).rejects.toMatchObject({ code: "session_busy" });
  expect(scene.agent.last().closes).toBe(0);
  scene.agent.report({ type: "background-files", running: false });
  scene.db.exec(
    "CREATE TRIGGER refuse_change BEFORE UPDATE OF project_id ON sessions BEGIN SELECT RAISE(ABORT,'write failed'); END",
  );
  await expect(run()).rejects.toThrow(/write failed/);
  expect((await scene.data(session)).project).toBe(scene.project);
  await scene.turnDone(session, "still here");
  expect(scene.agent.last().options).toMatchObject({ folder: repo, reference: "saved" });
});

test("a move refuses an agent that cannot resume before closing it", async () => {
  const scene = await open();
  const session = await inProject(scene);
  scene.agent.manual.canResume = false;
  await savedTurn(scene, session);
  await expect(move(scene, session, scene.project, "no-folder")).rejects.toThrow(/cannot resume/);
  expect(scene.agent.last().closes).toBe(0);
  expect((await scene.data(session)).project).toBe(scene.project);
});

test("a shared worktree cannot be detached, even by its owner", async () => {
  const scene = await open();
  const session = await scene.start();
  const copy = await inProject(scene);
  const { folder } = await scene.details(session);
  scene.db
    .prepare(
      "UPDATE sessions SET worktree_id=(SELECT worktree_id FROM sessions WHERE id=?) WHERE id=?",
    )
    .run(session, copy);
  await expect(move(scene, session, scene.project, "no-folder")).rejects.toThrow(
    /Another session uses/,
  );
  expect((await scene.details(session)).folder).toBe(folder);
  expect(existsSync(join(dataDir, "without-folder"))).toBe(false);
});

test("a move holds the claim while closing and rechecks the destination before writing", async () => {
  const scene = await open();
  const session = await inProject(scene);
  const path = join(root, "next");
  mkdirSync(path);
  const next = await scene.add(path);
  await savedTurn(scene, session);
  let finish!: () => void;
  scene.agent.failures.holdClose = new Promise((resolve) => {
    finish = resolve;
  });
  const first = move(scene, session, scene.project, next);
  try {
    await vi.waitFor(() => expect(scene.agent.last().closes).toBe(1));
    await expect(move(scene, session, scene.project, "no-folder")).rejects.toMatchObject({
      code: "session_busy",
    });
    renameSync(path, path + "-gone");
  } finally {
    finish();
  }
  await expect(first).rejects.toThrow(/available folder/);
  await scene.turnDone(session, "again");
  expect(scene.agent.last().options.folder).toBe(repo);
});

test("a move to a private folder preserves queued messages and rolls back a failed write", async () => {
  const scene = await open();
  const session = await inProject(scene);
  await scene.call("sessions.send", { session, text: "first" });
  await vi.waitFor(() => expect(scene.agent.last().turns).toEqual(["first"]));
  await scene.call("sessions.send", { session, text: "later", delivery: "queue" });
  scene.agent.report({ type: "reference", reference: "saved" });
  scene.agent.report({ type: "turn-ended", outcome: "failed", error: "stopped here" });
  const queued = () => scene.call("sessions.queue", { session });
  const before = await queued();
  expect(before.entries).toMatchObject([{ text: "later" }]);
  const run = () => move(scene, session, scene.project, "no-folder");
  scene.db.exec(
    "CREATE TRIGGER refuse_move BEFORE UPDATE OF project_id ON sessions BEGIN SELECT RAISE(ABORT,'write failed'); END",
  );
  await expect(run()).rejects.toThrow(/write failed/);
  expect((await scene.data(session)).project).toBe(scene.project);
  expect(readdirSync(join(dataDir, "without-folder"))).toEqual([]);
  scene.db.exec("DROP TRIGGER refuse_move");
  const { project } = await run();
  expect((await scene.data(session)).project).toBe(project);
  expect(await queued()).toEqual(before);
  expect(scene.db.prepare("SELECT trust FROM projects WHERE id=?").get(project)).toEqual({
    trust: "ask",
  });
});

test("moving a worktree session retains the old branch, files and resume path", async () => {
  const scene = await open();
  const session = await scene.start({ branch: "preserved" });
  const { folder } = await scene.details(session);
  await savedTurn(scene, session);
  writeFileSync(join(folder, "a.txt"), "index");
  git(env, folder, "add", "a.txt");
  writeFileSync(join(folder, "a.txt"), "edited");
  writeFileSync(join(folder, "loose"), "new");
  const { project } = await move(scene, session, scene.project, "no-folder");
  expect(git(env, folder, "branch", "--show-current").trim()).toBe("preserved");
  expect(git(env, folder, "status", "--porcelain")).toContain("MM a.txt\n?? loose");
  expect(
    scene.db.prepare("SELECT session_id,project_id FROM worktrees WHERE folder=?").get(folder),
  ).toMatchObject({ session_id: null, project_id: scene.project });
  await scene.call("projects.setTrust", { project, trust: "trusted" });
  await scene.turnDone(session, "next");
  expect(scene.agent.last().options.folder).toBe(join(dataDir, "without-folder", project));
  expect(scene.agent.last().options.movedFrom?.(folder)).toBe(true);
});

test("two open sessions fail before sending in a missing folder and both use its new path", async () => {
  const scene = await open();
  const first = await inProject(scene);
  const second = await inProject(scene);
  await savedTurn(scene, first);
  await savedTurn(scene, second);
  const project = scene.project;
  const path = join(root, "renamed");
  renameSync(repo, path);
  for (const session of [first, second]) {
    await scene.call("sessions.send", { session, text: "next" });
    await vi.waitFor(async () => expect((await scene.data(session)).state).toBe("error"));
    const { items } = await scene.call("timeline.fetch", { session });
    expect(items.at(-1)).toMatchObject({
      kind: "turn-end",
      outcome: "failed",
      why: expect.stringContaining("folder"),
    });
  }
  expect(scene.agent.opened.map(({ turns }) => turns)).toEqual([["go"], ["go"]]);
  expect(await scene.call("projects.missing", { project })).toEqual({ missing: true });
  renameSync(path, repo);
  expect(await scene.call("projects.missing", { project })).toEqual({ missing: false });
  await scene.turnDone(second, "back");
  renameSync(repo, path);
  expect((await scene.call("projects.relocate", { project, path })).warning).toBe("");
  for (const id of [first, second]) {
    await scene.turnDone(id, "next");
    expect(scene.agent.last().options.folder).toBe(path);
  }
});

test("checking a restored path tells both directory subscribers once without moving the project", async () => {
  const { call, directory, project } = await open();
  const path = repo + "-gone";
  const check = () => call("projects.missing", { project });
  expect(await check()).toEqual({ missing: false });
  renameSync(repo, path);
  expect(await check()).toEqual({ missing: true });
  expect(directory.get("project", project)?.data.folderMissing).toBe(true);
  const clients = [vi.fn(), vi.fn()];
  const subscriptions = clients.map((client) => directory.subscribe(undefined, client));
  expect(await check()).toEqual({ missing: true });
  renameSync(path, repo);
  expect(await check()).toEqual({ missing: false });
  expect(await check()).toEqual({ missing: false });
  for (const subscription of subscriptions) subscription.unsubscribe();
  const restored = { kind: "project", id: project, data: { path: repo, folderMissing: false } };
  for (const client of clients)
    expect(client.mock.calls).toMatchObject([[{ entities: [restored] }]]);
});

test("the same session resumes with its history in a fresh private folder, even after restart", async () => {
  const scene = await open();
  const session = await inProject(scene);
  const other = await inProject(scene);
  const project = scene.project;
  await scene.call("sessions.send", { session, text: "first" });
  await vi.waitFor(() => expect(scene.agent.last().turns).toEqual(["first"]));
  scene.agent.report({ type: "reference", reference: "continue-me" });
  scene.agent.report({ type: "turn-ended", outcome: "done" });
  const path = repo + "-gone";
  renameSync(repo, path);
  await scene.call("sessions.send", { session, text: "second" });
  await vi.waitFor(async () => expect((await scene.data(session)).state).toBe("error"));
  const before = await scene.call("timeline.fetch", { session });
  function watch() {
    const changes: string[] = [];
    const { unsubscribe } = scene.directory.subscribe(undefined, ({ entities }) => {
      for (const row of entities) {
        if (row.kind === "project" && "withoutFolder" in row.data && row.data.withoutFolder)
          changes.push("private " + row.id);
        if (row.kind === "session") changes.push(row.id + " in " + row.data.project);
      }
    });
    return () => {
      unsubscribe();
      return changes;
    };
  }
  const first = watch();
  const second = watch();
  const { project: fresh } = await scene.call("sessions.continueWithoutFolder", {
    session,
    project,
  });
  for (const changes of [first(), second()])
    expect(changes).toEqual(["private " + fresh, session + " in " + fresh]);
  const folder = join(dataDir, "without-folder", fresh);
  expect(statSync(folder).mode & 0o777).toBe(0o700);
  expect(readdirSync(folder)).toEqual([]);
  expect(readFileSync(join(path, "a.txt"), "utf8")).toBe("one\n");
  expect(scene.agent.last().closes).toBe(1);
  expect((await scene.data(session)).project).toBe(fresh);
  expect((await scene.data(other)).project).toBe(project);
  expect(scene.db.prepare("SELECT path,trust FROM projects WHERE id=?").get(project)).toEqual({
    path: repo,
    trust: "trusted",
  });
  expect(scene.db.prepare("SELECT path,trust FROM projects WHERE id=?").get(fresh)).toEqual({
    path: folder,
    trust: "ask",
  });
  expect(await scene.call("projects.missing", { project })).toEqual({ missing: true });
  await expect(
    scene.call("sessions.continueWithoutFolder", { session, project }),
  ).rejects.toMatchObject({ code: "not_allowed" });
  expect(readdirSync(join(dataDir, "without-folder"))).toEqual([fresh]);
  await stopScenes();
  const reopened = await open({ db: scene.db });
  expect((await reopened.data(session)).project).toBe(fresh);
  expect(await reopened.call("timeline.fetch", { session })).toEqual(before);
  if ((await reopened.call("projects.toTrust", { project: fresh })).holds)
    await reopened.call("projects.setTrust", { project: fresh, trust: "trusted" });
  await reopened.turnDone(session, "second");
  const resumed = reopened.agent.last();
  expect(resumed.options).toMatchObject({ folder, reference: "continue-me" });
  expect(resumed.options.movedFrom?.(repo)).toBe(true);
  expect(resumed.turns).toEqual(["second"]);
  await reopened.call("sessions.send", { session: other, text: "still missing" });
  await vi.waitFor(async () => expect((await reopened.data(other)).state).toBe("error"));
});

test("a private recovery remembers the folder the agent last used before a shared relocation", async () => {
  const scene = await open();
  const { call } = scene;
  const original = join(root, "first");
  mkdirSync(original);
  const project = await scene.add(original);
  const session = await inProject(scene, project);
  const other = await inProject(scene, project);
  await savedTurn(scene, session);
  await savedTurn(scene, other);
  const renamed = join(root, "renamed");
  renameSync(original, renamed);
  expect((await call("projects.relocate", { project, path: renamed })).warning).toBe("");
  renameSync(renamed, renamed + "-gone");
  const { project: fresh } = await call("sessions.continueWithoutFolder", { session, project });
  await stopScenes();
  const reopened = await open({ db: scene.db });
  expect((await reopened.data(other)).project).toBe(project);
  await reopened.call("projects.setTrust", { project: fresh, trust: "trusted" });
  await reopened.turnDone(session, "continue");
  const { options } = reopened.agent.last();
  expect(options.reference).toBe(`saved-${session}`);
  expect(options.movedFrom?.(renamed)).toBe(true);
  expect(options.movedFrom?.(original)).toBe(true);
  expect(options.movedFrom?.(repo)).toBe(false);
  renameSync(renamed + "-gone", renamed);
  await reopened.turnDone(other, "back");
  const sibling = reopened.agent.last().options;
  expect(sibling.reference).toBe(`saved-${other}`);
  expect(sibling.movedFrom?.(original)).toBe(true);
  expect(sibling.movedFrom?.(options.folder)).toBe(false);
});

test("continuing in an empty folder keeps the session in the same mission thread", async () => {
  const scene = await open({ grant: true });
  const session = await inProject(scene);
  await savedTurn(scene, session);
  const program = { agent: "test", model: null, thinkingLevel: null };
  const { mission } = await scene.call(
    "missions.create",
    { title: "Draw a map", icon: "", coordinator: program, worker: program },
    [missionNamesFeature],
  );
  const { thread } = await scene.call("missions.addSession", { id: mission.id, session });
  renameSync(repo, repo + "-gone");
  const { project } = await scene.call("sessions.continueWithoutFolder", {
    session,
    project: scene.project,
  });
  const expected = { project, mission: { id: mission.id, part: thread } };
  expect(await scene.data(session)).toMatchObject(expected);
  await stopScenes();
  const restarted = await open({ db: scene.db, grant: true });
  expect(await restarted.data(session)).toMatchObject(expected);
});

test("empty folder recovery refuses healthy, stale, archived, busy and worktree sessions", async () => {
  const scene = await open();
  const project = scene.project;
  const session = await inProject(scene);
  const tree = await scene.start();
  const archived = await inProject(scene);
  await scene.call("sessions.archive", { session: archived, archived: true });
  const move = (id: string, expected = project) =>
    scene.call("sessions.continueWithoutFolder", { session: id, project: expected });
  await expect(move(session)).rejects.toMatchObject({ code: "not_allowed" });
  await scene.call("sessions.send", { session, text: "keep working" });
  await vi.waitFor(() => expect(scene.agent.last().turns).toEqual(["keep working"]));
  const path = repo + "-gone";
  renameSync(repo, path);
  await expect(move(session)).rejects.toMatchObject({ code: "session_busy" });
  await expect(scene.call("projects.relocate", { project, path })).rejects.toMatchObject({
    code: "session_busy",
  });
  scene.agent.report({ type: "turn-ended", outcome: "done" });
  await expect(move(session, "different")).rejects.toMatchObject({ code: "not_allowed" });
  await expect(move(archived)).rejects.toMatchObject({ code: "session_archived" });
  await expect(move(tree)).rejects.toMatchObject({ code: "invalid_params" });
  expect(existsSync(join(dataDir, "without-folder"))).toBe(false);
  expect((await scene.data(session)).project).toBe(project);
});

test("a missing folder on the first send can be replaced before the agent has opened", async () => {
  const scene = await open();
  const session = await inProject(scene);
  renameSync(repo, repo + "-gone");
  await scene.call("sessions.send", { session, text: "first" });
  await vi.waitFor(async () => expect((await scene.data(session)).state).toBe("error"));
  const { project } = await scene.call("sessions.continueWithoutFolder", {
    session,
    project: scene.project,
  });
  expect(scene.agent.opened).toHaveLength(0);
  expect((await scene.data(session)).project).toBe(project);
});

test.each([
  { saved: true, canResume: false },
  { saved: false, canResume: false },
  { saved: false, canResume: true },
  { saved: false, canResume: undefined },
])(
  "recovery leaves an agent open when it cannot resume (saved: $saved, canResume: $canResume)",
  async ({ saved, canResume }) => {
    const scene = await open();
    const session = await inProject(scene);
    scene.agent.manual.canResume = canResume;
    await scene.call("sessions.send", { session, text: "here" });
    await vi.waitFor(() => expect(scene.agent.last().turns).toEqual(["here"]));
    if (saved) scene.agent.report({ type: "reference", reference: "old" });
    scene.agent.report({ type: "turn-ended", outcome: "done" });
    renameSync(repo, repo + "-gone");
    await scene.call("sessions.send", { session, text: "next" });
    await vi.waitFor(async () => expect((await scene.data(session)).state).toBe("error"));
    await expect(
      scene.call("sessions.continueWithoutFolder", { session, project: scene.project }),
    ).rejects.toThrow(/cannot resume/);
    await expect(
      scene.call("projects.relocate", { project: scene.project, path: repo + "-gone" }),
    ).rejects.toThrow(/cannot resume/);
    expect(scene.agent.last().closes).toBe(0);
    expect((await scene.data(session)).project).toBe(scene.project);
    renameSync(repo + "-gone", repo);
    await scene.turnDone(session, "still here");
    expect(scene.agent.opened).toHaveLength(1);
  },
);

test("an unopened copy keeps its original project when the agent cannot resume a copy elsewhere", async () => {
  const program = testAdapter("writer");
  const scene = await open({
    writer: { ...program.adapter, copies: true, canResumeInAnotherFolder: false },
  });
  const { project, call } = scene;
  const {
    session: { id },
  } = await call("sessions.start", { project, agent: "writer" });
  await call("sessions.send", { session: id, text: "first" });
  await vi.waitFor(() => expect(program.last().turns).toEqual(["first"]));
  program.report({ type: "reference", reference: "original" });
  program.report({ type: "point", point: { before: "first" } });
  program.report({ type: "turn-ended", outcome: "done" });
  const { items } = await call("timeline.fetch", { session: id });
  const { session } = await call("sessions.copy", { session: id, item: items[0]!.id });
  renameSync(repo, repo + "-gone");
  await expect(call("sessions.continueWithoutFolder", { session, project })).rejects.toThrow(
    /cannot resume/,
  );
  expect((await scene.data(session)).project).toBe(project);
  expect(program.last().closes).toBe(0);
});

test("a concurrent request and a folder restored while closing cannot change the binding", async () => {
  const scene = await open();
  const session = await inProject(scene);
  await savedTurn(scene, session);
  const path = repo + "-gone";
  renameSync(repo, path);
  const move = () =>
    scene.call("sessions.continueWithoutFolder", { session, project: scene.project });
  let releaseClose!: () => void;
  scene.agent.failures.holdClose = new Promise((resolve) => {
    releaseClose = resolve;
  });
  const pending = move();
  try {
    await vi.waitFor(() => expect(scene.agent.last().closes).toBe(1));
    await expect(move()).rejects.toMatchObject({ code: "session_busy" });
    renameSync(path, repo);
  } finally {
    releaseClose();
  }
  await expect(pending).rejects.toMatchObject({ code: "not_allowed" });
  expect(existsSync(join(dataDir, "without-folder"))).toBe(false);
  expect((await scene.data(session)).project).toBe(scene.project);
  await scene.turnDone(session, "back");
});

test("a failed write rolls the new project back, keeping the session and queue for another attempt", async () => {
  const scene = await open();
  const session = await inProject(scene);
  await scene.call("sessions.send", { session, text: "first" });
  await vi.waitFor(() => expect(scene.agent.last().turns).toEqual(["first"]));
  await scene.call("sessions.send", { session, text: "later", delivery: "queue" });
  scene.agent.report({ type: "reference", reference: "queued" });
  scene.agent.report({ type: "turn-ended", outcome: "failed", error: "stopped here" });
  const queue = () => scene.call("sessions.queue", { session });
  const before = await queue();
  expect(before.entries).toMatchObject([{ text: "later" }]);
  renameSync(repo, repo + "-gone");
  scene.db.exec(
    "CREATE TRIGGER refuse_change BEFORE UPDATE OF project_id ON sessions BEGIN SELECT RAISE(ABORT,'write failed'); END",
  );
  const move = () =>
    scene.call("sessions.continueWithoutFolder", { session, project: scene.project });
  await expect(move()).rejects.toThrow(/write failed/);
  expect((await scene.data(session)).project).toBe(scene.project);
  expect(scene.db.prepare("SELECT id FROM projects").all()).toEqual([{ id: scene.project }]);
  expect(readdirSync(join(dataDir, "without-folder"))).toEqual([]);
  scene.db.exec("DROP TRIGGER refuse_change");
  const { project } = await move();
  expect((await scene.data(session)).project).toBe(project);
  expect(await queue()).toEqual(before);
});

test("being unable to check a folder does not mean it is missing", async () => {
  const scene = await open();
  const parent = join(root, "locked");
  const folder = join(parent, "private");
  mkdirSync(folder, { recursive: true });
  const project = await scene.add(folder);
  const session = await inProject(scene, project);
  chmodSync(parent, 0);
  try {
    await expect(scene.call("projects.missing", { project })).rejects.toMatchObject({
      code: "permission_denied",
    });
    await expect(
      scene.call("sessions.continueWithoutFolder", { session, project }),
    ).rejects.toMatchObject({ code: "permission_denied" });
    expect((await scene.data(session)).project).toBe(project);
  } finally {
    chmodSync(parent, 0o700);
  }
});

test("a renamed repository keeps its sessions and repairs its marked worktrees", async () => {
  const scene = await open();
  const session = await inProject(scene);
  await savedTurn(scene, session);
  const first = await scene.start();
  const second = await scene.start();
  const { folder } = await scene.details(second);
  renameSync(folder, folder + "-gone");
  const path = join(root, "new");
  renameSync(repo, path);
  expect(await scene.call("projects.relocate", { project: scene.project, path })).toEqual({
    warning: "",
    confirm: "",
    missing: [{ folder }],
  });
  await expect(
    scene.call("sessions.send", { session: second, text: "stay blocked" }),
  ).rejects.toMatchObject({ code: "worktree_missing" });
  await expect(
    scene.call("sessions.continueWithoutFolder", { session: second, project: scene.project }),
  ).rejects.toMatchObject({ code: "invalid_params" });
  await scene.turnDone(session, "continue");
  expect(scene.agent.last().options.folder).toBe(path);
  await scene.turnDone(first);
  expect(scene.agent.last().options.folder).toBe((await scene.details(first)).folder);
});

test.each([
  { saved: false, canResume: true },
  { saved: true, canResume: false },
])(
  "a worktree agent that cannot reopen blocks a trust reset but allows a rename (saved: $saved)",
  async ({ saved, canResume }) => {
    const scene = await open();
    const { project, call } = scene;
    const session = await scene.start();
    scene.agent.manual.canResume = canResume;
    if (saved) await savedTurn(scene, session);
    else await scene.turnDone(session);
    const path = join(root, "different");
    initRepository(env, path);
    const renamed = join(root, "renamed");
    renameSync(repo, renamed);

    const { warning, confirm } = await call("projects.relocate", { project, path });
    expect(warning).toContain("no first commit");
    await expect(call("projects.relocate", { project, path, confirm })).rejects.toThrow(
      /cannot resume/,
    );
    expect(scene.directory.get("project", project)?.data).toMatchObject({
      path: repo,
      trust: "trusted",
    });
    expect(scene.agent.last().closes).toBe(0);

    expect((await call("projects.relocate", { project, path: renamed })).warning).toBe("");
    await scene.turnDone(session, "continue");
    expect(scene.agent.opened).toHaveLength(1);
    expect(scene.agent.last().turns).toEqual(["go", "continue"]);
  },
);

test.each([
  { reset: false, asked: false },
  { reset: true, asked: false },
  { reset: true, asked: true },
])(
  "relocation protects an open worktree and its side chat (trust reset: $reset, question asked: $asked)",
  async ({ reset, asked }) => {
    const program = testAdapter("other");
    const { call, project, db } = await open({
      grant: true,
      writer: { ...program.adapter, tools: "http", copies: true, onlyTools: true },
    });
    const {
      session: { id: session },
    } = await call("sessions.start", {
      project,
      agent: "other",
      worktree: { base: { kind: "current" }, branch: "notes" },
    });
    await call("sessions.send", { session, text: "start" });
    await vi.waitFor(() => expect(program.last().turns).toHaveLength(1));
    program.report({ type: "reference", reference: "main" });
    program.report({ type: "turn-ended", outcome: "done" });
    const { chat } = await call("sideChats.open", { session });
    await vi.waitFor(() => expect(program.opened).toHaveLength(2));
    if (asked) {
      await call("sideChats.send", { chat: chat.id, text: "What changed?" });
      await vi.waitFor(() => expect(program.last().turns).toHaveLength(1));
      program.report({ type: "turn-ended", outcome: "done" });
    }
    const path = join(root, "new");
    renameSync(repo, path);
    if (reset) db.prepare("DELETE FROM settings WHERE name=?").run("projectIdentity/" + project);
    const review = await call("projects.relocate", { project, path });
    if (asked) {
      await expect(
        call("projects.relocate", { project, path, confirm: review.confirm }),
      ).rejects.toThrow(/side chat cannot resume/);
      expect(program.opened.map((entry) => entry.closes)).toEqual([0, 0]);
      return;
    }
    if (reset) await call("projects.relocate", { project, path, confirm: review.confirm });
    expect(program.opened.map((entry) => entry.closes)).toEqual(reset ? [1, 1] : [0, 0]);
  },
);

test("an agent opened in the new location during worktree repair stays open", async () => {
  const scene = await open();
  const { call, project, db } = scene;
  const session = await inProject(scene);
  await scene.start();
  const path = join(root, "renamed");
  renameSync(repo, path);
  db.prepare("DELETE FROM settings WHERE name=?").run("projectIdentity/" + project);
  const { confirm } = await call("projects.relocate", { project, path });
  const repair = presence.repairRecord;
  vi.spyOn(presence, "repairRecord").mockImplementationOnce(async (...args) => {
    await call("projects.setTrust", { project, trust: "trusted" });
    await scene.turnDone(session);
    return repair(...args);
  });
  await call("projects.relocate", { project, path, confirm });
  expect(scene.agent.last().options.folder).toBe(path);
  expect(scene.agent.last().closes).toBe(0);
});

test("a different Git repository needs a yes for that place and refuses another added folder", async () => {
  const scene = await open();
  const path = join(root, "other");
  initRepository(env, path);
  const move = (to: string, confirm?: string) =>
    scene.call("projects.relocate", {
      project: scene.project,
      path: to,
      ...(confirm && { confirm }),
    });
  await expect(move(path)).rejects.toMatchObject({ code: "not_allowed" });
  renameSync(repo, repo + "-old");
  const review = await move(path);
  expect(review.warning).toContain("no first commit");
  expect(scene.db.prepare("SELECT path FROM projects").get()?.path).toBe(repo);
  const plain = join(root, "plain");
  mkdirSync(plain);
  expect((await move(plain, review.confirm)).warning).toContain("outside Git");
  await scene.add(plain);
  symlinkSync(plain, plain + "-link");
  await expect(move(plain + "-link", review.confirm)).rejects.toMatchObject({
    code: "already_added",
  });
  expect((await move(path, review.confirm)).warning).toBe("");
  expect(scene.db.prepare("SELECT trust FROM projects WHERE path = ?").get(path)?.trust).toBe(
    "ask",
  );
});

test("the same remote is enough even without a common commit", async () => {
  const path = join(root, "other");
  initRepository(env, path);
  for (const folder of [repo, path])
    git(env, folder, "remote", "add", "origin", "https://example.org/a/b.git");
  const scene = await open();
  renameSync(repo, repo + "-old");
  expect((await scene.call("projects.relocate", { project: scene.project, path })).warning).toBe(
    "",
  );
  expect(scene.db.prepare("SELECT trust FROM projects").get()?.trust).toBe("trusted");
});

test("a plain folder keeps its settings and automation at the new path", async () => {
  const scene = await open();
  const old = join(root, "old");
  const path = join(root, "renamed");
  mkdirSync(old);
  const project = await scene.add(old);
  const gone = () => scene.call("projects.missing", { project });
  expect(await gone()).toEqual({ missing: false });
  await scene.call("projects.rename", { id: project, name: "Notes" });
  const { schedule } = await scene.call("schedules.create", {
    name: "Read notes",
    enabled: true,
    trigger: { kind: "time", time: { kind: "every", minutes: 20 } },
    prompt: "Read the notes",
    target: { kind: "new", project, agent: "test" },
  });
  renameSync(old, path);
  expect(await gone()).toEqual({ missing: true });
  expect(await scene.call("projects.relocate", { project, path })).toEqual({
    warning: "",
    confirm: "",
    missing: [],
  });
  expect(await gone()).toEqual({ missing: false });
  expect(
    scene.db.prepare("SELECT path,name,trust FROM projects WHERE id=?").get(project),
  ).toMatchObject({ path, name: "Notes", trust: "trusted" });
  await scene.call("schedules.runNow", { id: schedule.id });
  await vi.waitFor(() => expect(scene.agent.last().options.folder).toBe(path));
});

test("without a saved identity the choice needs confirmation, even across a restart", async () => {
  const scene = await open();
  const path = join(root, "new");
  renameSync(repo, path);
  scene.db.prepare("DELETE FROM settings WHERE name=?").run("projectIdentity/" + scene.project);
  const reopened = await open({ db: scene.db });
  const params = { project: scene.project, path };
  const review = await reopened.call("projects.relocate", params);
  expect(review.warning).toContain("could not check");
  expect(
    (await reopened.call("projects.relocate", { ...params, confirm: review.confirm })).warning,
  ).toBe("");
});

test("history is remembered after restart and a different checkout with a shared first commit fits", async () => {
  const scene = await open();
  const path = join(root, "copy");
  git(env, root, "clone", repo, path);
  git(env, path, "remote", "remove", "origin");
  renameSync(repo, repo + "-gone");
  const reopened = await open({ db: scene.db });
  const project = scene.project;
  expect((await reopened.call("projects.relocate", { project, path })).warning).toBe("");
  expect((await reopened.call("projects.missing", { project })).missing).toBe(false);
  expect(await reopened.call("projects.remove", { id: project })).toBeDefined();
  expect(
    scene.db.prepare("SELECT value FROM settings WHERE name=?").get("projectIdentity/" + project),
  ).toBeUndefined();
});

test("a worktree without its Whaleshark mark is named and its link is left alone", async () => {
  const scene = await open();
  const session = await scene.start();
  const { folder } = await scene.details(session);
  const marked = await scene.start();
  const link = join(folder, ".git");
  const original = readFileSync(link, "utf8");
  const record = basename(original.trim());
  writeFileSync(join(repo, ".git", "worktrees", record, "whaleshark"), "another");
  const path = join(root, "renamed");
  renameSync(repo, path);
  expect((await scene.call("projects.relocate", { project: scene.project, path })).missing).toEqual(
    [{ folder }],
  );
  expect(head((await scene.details(marked)).folder)).toBe(head(path));
  expect(readFileSync(link, "utf8")).toBe(original);
});

test("the same remote path on another port needs confirmation", async () => {
  const path = join(root, "other");
  initRepository(env, path);
  git(env, repo, "remote", "add", "origin", "https://example.org:8443/a/b.git");
  git(env, path, "remote", "add", "origin", "https://example.org:9443/a/b.git");
  const scene = await open();
  renameSync(repo, repo + "-old");
  expect(
    (await scene.call("projects.relocate", { project: scene.project, path })).warning,
  ).toContain("no first commit");
});

test("relative remotes with different parents do not match", async () => {
  const path = join(root, "other", "copy");
  for (const f of [join(repo, "..", "origin.git"), join(path, "..", "origin.git"), path])
    initRepository(env, f);
  for (const f of [repo, path]) git(env, f, "remote", "add", "origin", "../origin.git");
  const scene = await open();
  renameSync(repo, repo + "-old");
  expect(
    (await scene.call("projects.relocate", { project: scene.project, path })).warning,
  ).toContain("no first commit");
});

test("a shared remote still matches a partial clone", async () => {
  const path = join(root, "other");
  initRepository(env, path);
  for (const f of [repo, path])
    git(env, f, "remote", "add", "origin", "https://example.org/a/b.git");
  git(env, path, "config", "remote.origin.promisor", "true");
  git(env, path, "config", "remote.origin.partialclonefilter", "blob:none");
  expect(git(env, path, "remote", "-v")).toContain("(fetch) [blob:none]");
  const scene = await open();
  renameSync(repo, repo + "-old");
  expect((await scene.call("projects.relocate", { project: scene.project, path })).warning).toBe(
    "",
  );
});

test("a worktree marked missing on restart resumes after choosing the renamed repository", async () => {
  const scene = await open();
  const session = await scene.start();
  const path = join(root, "renamed");
  renameSync(repo, path);
  const reopened = await open({ db: scene.db });
  await vi.waitFor(async () =>
    expect((await reopened.data(session)).worktree?.state).toBe("missing"),
  );
  expect(
    (await reopened.call("projects.relocate", { project: scene.project, path })).missing,
  ).toEqual([]);
  expect((await reopened.data(session)).worktree?.state).toBe("ready");
  await reopened.turnDone(session);
});
