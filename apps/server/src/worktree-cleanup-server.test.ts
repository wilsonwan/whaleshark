import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test, expect, vi } from "vite-plus/test";
import { git, commitAll, initRepository, testGitEnvironment, write } from "./git-test-support.ts";
import { migrations } from "./migrations.ts";
import { openStorage } from "./storage.ts";
import {
  connect,
  dataDir,
  entityData,
  folder,
  home,
  root,
  start,
  timeline,
  useSessionServers,
} from "./test-session-server.ts";

vi.setConfig({ testTimeout: 60_000 });
useSessionServers();

async function scene() {
  const env = {
    ...testGitEnvironment(root),
    GIT_CONFIG_GLOBAL: join(home, ".gitconfig"),
    WHALESHARK_TERMINAL_HOST: "detached",
  };
  initRepository(env, folder);
  write(folder, "first");
  commitAll(env, folder);
  const bare = join(root, "bare");
  git(env, root, "init", "--bare", bare);
  git(env, folder, "remote", "add", "origin", bare);
  git(env, folder, "push", "origin", "main");
  git(env, folder, "remote", "set-head", "origin", "main");
  const server = await start("worktree-cleanup", env);
  const peer = await connect();
  const client = peer.client;
  const { project } = await client.call("projects.add", { path: folder });
  const make = async (branch: string) => {
    const { session } = await client.call("sessions.start", {
      project: project.id,
      agent: "fake",
      worktree: { base: { kind: "current" }, branch },
    });
    const details = await client.call("sessions.worktree", { session: session.id });
    return { session: session.id, folder: details.folder };
  };
  const merged = await make("merged");
  const idle = await make("idle");
  const dirty = await make("dirty");
  write(dirty.folder, "loose");
  write(merged.folder, "work");
  commitAll(env, merged.folder);
  git(env, folder, "push", "origin", "merged:main");
  const advance = async (ms: number) => {
    writeFileSync(join(home, "advance"), String(ms));
    await client.call("ping", {});
  };
  await advance(15 * 86_400_000);
  return { project, client, peer, server, merged, idle, dirty, advance, env };
}

test("detached worktrees still undergo cleanup and project removal checks", async () => {
  const { client, project, merged, idle, dirty, advance, server } = await scene();
  for (const { session } of [merged, idle, dirty]) {
    await client.call("sessions.archive", { session, archived: true });
    await client.call("sessions.delete", { session });
  }
  const review = await client.call("worktrees.cleanupPlan", {});
  expect(review.proposed.map((item) => item.folder)).toEqual([merged.folder, idle.folder]);
  expect(review.skipped).toMatchObject([{ branch: "dirty", reason: "changes" }]);
  await client.call("settings.update", { worktreeSweep: true });
  await advance(60_000);
  await server.waitForLog(/Automatic worktree cleanup removed 1, changed 0, failed 0/);
  expect(existsSync(merged.folder)).toBe(false);
  expect(existsSync(idle.folder)).toBe(true);
  await client.call("projects.remove", { id: project.id });
  expect(existsSync(idle.folder)).toBe(false);
  expect(existsSync(join(dirty.folder, "loose"))).toBe(true);
});

test("a socket client selects one worktree and sees the removed session in the directory", async () => {
  const { client, peer, merged, idle, dirty } = await scene();
  const review = await client.call("worktrees.cleanupPlan", {});
  expect(review.proposed).toMatchObject([
    { session: merged.session, why: "merged" },
    { session: idle.session, why: "idle" },
  ]);
  expect(review.skipped).toMatchObject([{ session: dirty.session, reason: "changes" }]);
  expect(
    await client.call("worktrees.cleanUp", {
      plan: review.plan,
      remove: [merged.session],
      deleteBranches: [],
    }),
  ).toEqual({
    results: [
      { session: merged.session, outcome: "removed", branchDeleted: true, folderLeft: false },
    ],
  });
  expect((await entityData(peer, "session", merged.session)).worktree?.state).toBe("removed");
  expect(existsSync(merged.folder)).toBe(false);
  expect(existsSync(idle.folder)).toBe(true);
  expect(existsSync(join(dirty.folder, "loose"))).toBe(true);
});

test("enabling the sweep removes an archived session's merged branch and appends the notice", async () => {
  const { client, peer, merged, idle, dirty, advance, server, env } = await scene();
  await client.call("sessions.archive", { session: merged.session, archived: true });
  await client.call("settings.update", { worktreeSweep: true });
  await advance(59_999);
  expect(existsSync(merged.folder)).toBe(true);
  await advance(1);
  await server.waitForLog(/Automatic worktree cleanup removed 1, changed 0, failed 0/);
  expect(await timeline(peer, merged.session)).toMatchObject([
    {
      kind: "notice",
      text: "The automatic cleanup removed this worktree and its branch merged: it was merged into refs/remotes/origin/main",
    },
  ]);
  expect(git(env, folder, "branch", "--list", "merged")).toBe("");
  expect(existsSync(idle.folder)).toBe(true);
  expect(existsSync(dirty.folder)).toBe(true);
});

test("migration 21 backs up attached worktrees and gives completed turns a fresh grace period once", async () => {
  mkdirSync(dataDir, { mode: 0o700 });
  const previous = migrations.findIndex((m) => m.number === 21);
  const { db } = await openStorage({
    dataDir,
    uid: process.getuid!(),
    stopRequested: () => false,
    migrations: migrations.slice(0, previous),
  });
  db.prepare("INSERT INTO projects(id,name,path) VALUES ('p','Project',?)").run(folder);
  for (const id of ["done", "error", "stopped", "idle"]) {
    db.prepare(
      "INSERT INTO sessions(id,project_id,agent,title,state,created,last_activity,seq) VALUES (?,'p','fake','',?,1,10,2)",
    ).run(id, id);
    const path = join(folder, id);
    db.prepare(
      "INSERT INTO worktrees(id,project_id,session_id,repository,folder,session_folder,branch,base,base_commit,state,created) VALUES (?,'p',?,?,?,?,?,?,?,'missing',1)",
    ).run(
      id,
      id,
      join(folder, ".git"),
      path,
      path,
      id,
      JSON.stringify({ kind: "current" }),
      "a".repeat(40),
    );
    db.prepare("UPDATE sessions SET worktree_id=? WHERE id=?").run(id, id);
    if (id !== "idle")
      for (const seq of [1, 2]) {
        db.prepare(
          "INSERT INTO timeline_items(session_id,seq,id,rev,open,body) VALUES (?,?,?,?,0,?)",
        ).run(
          id,
          seq,
          String(seq),
          seq,
          JSON.stringify({ kind: "turn-end", time: seq * 10, outcome: "stopped" }),
        );
      }
  }
  db.close();
  const upgrade = () =>
    openStorage({ dataDir, uid: process.getuid!(), stopRequested: () => false, migrations });
  const now = vi.spyOn(Date, "now").mockReturnValue(1765450800000);
  try {
    const upgraded = await upgrade();
    upgraded.db.close();
    now.mockReturnValue(1765450900000);
    const reopened = await upgrade();
    expect(
      reopened.db
        .prepare("SELECT session_id,last_turn_end FROM worktrees ORDER BY session_id")
        .all(),
    ).toEqual([
      { session_id: "done", last_turn_end: 1765450800000 },
      { session_id: "error", last_turn_end: 20 },
      { session_id: "idle", last_turn_end: null },
      { session_id: "stopped", last_turn_end: 20 },
    ]);
    expect(reopened.db.prepare("SELECT DISTINCT last_activity FROM sessions").all()).toEqual([
      { last_activity: 10 },
    ]);
    reopened.db.close();
  } finally {
    now.mockRestore();
  }
  const backups = readdirSync(join(dataDir, "backups"));
  expect(backups).toEqual([expect.stringMatching(new RegExp("^server-v" + previous + "-"))]);
  const backup = new DatabaseSync(join(dataDir, "backups", backups[0]!), { readOnly: true });
  expect(
    backup
      .prepare(
        "SELECT count(*) AS n FROM sessions JOIN worktrees ON sessions.worktree_id=worktrees.id",
      )
      .get(),
  ).toEqual({ n: 4 });
  expect(backup.prepare("PRAGMA user_version").get()?.user_version).toBe(previous);
  backup.close();
});
