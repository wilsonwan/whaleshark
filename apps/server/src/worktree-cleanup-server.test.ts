import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, test, expect, vi } from "vite-plus/test";
import { git, commitAll, initRepository, testGitEnvironment, write } from "./git-test-support.ts";
import { programsOf } from "./agent-programs.ts";
import { migrations } from "./migrations.ts";
import { openStorage } from "./storage.ts";
import { terminalVariable } from "./terminals/host-protocol.ts";
import { endProcessesWith } from "./test-processes.ts";
import {
  connect,
  dataDir,
  entityData,
  folder,
  home,
  refusal,
  root,
  start,
  stop,
  turn,
  known,
  timeline,
  useSessionServers,
} from "./test-session-server.ts";

vi.setConfig({ testTimeout: 60_000 });
const wait = { timeout: 20_000 };
useSessionServers();
afterEach(() => endProcessesWith(root));

async function scene() {
  const env = {
    ...testGitEnvironment(root),
    GIT_CONFIG_GLOBAL: join(home, ".gitconfig"),
    WHALESHARK_TERMINAL_HOST: "detached",
    SHELL: "/bin/sh",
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
  return { project, client, peer, server, merged, idle, dirty, advance, env, make };
}

test("moving leaves staged, unstaged and new files in a discoverable detached worktree", async () => {
  const { client, peer, project, dirty, env } = await scene();
  write(dirty.folder, "first", "staged");
  git(env, dirty.folder, "add", "first");
  write(dirty.folder, "first", "edited");
  const path = join(root, "next");
  mkdirSync(path);
  const { project: destination } = await client.call("projects.add", { path });
  await client.call("projects.setTrust", { project: destination.id, trust: "trusted" });
  await client.call("sessions.moveToFolder", {
    session: dirty.session,
    project: project.id,
    destination: destination.id,
  });
  expect(git(env, dirty.folder, "branch", "--show-current").trim()).toBe("dirty");
  expect(git(env, dirty.folder, "status", "--porcelain")).toContain("MM first\n?? loose");
  const plan = await client.call("worktrees.cleanupPlan", {});
  expect(plan.skipped).toContainEqual(
    expect.objectContaining({ branch: "dirty", reason: "changes" }),
  );
  expect(await turn(peer, dirty.session, "folder")).toBe("done");
  expect(known(await timeline(peer, dirty.session))).toContainEqual(
    expect.objectContaining({ kind: "agent", text: "Working in " + path }),
  );
});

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

test("cleanup leaves a worktree alone while its setup runs and removes it once setup has finished", async () => {
  const { client, project, advance, make } = await scene();
  await client.call("projects.setTrust", { project: project.id, trust: "trusted" });
  await client.call("projects.setChoices", {
    project: project.id,
    commands: [{ name: "Prepare", line: "read answer", setup: true }],
  });
  const { session, folder: tree } = await make("prepared");
  const setup = async () => (await client.call("sessions.worktreeSetup", { session })).setup!;
  const terminal = await vi.waitFor(async () => {
    await advance(50);
    const running = await setup();
    expect(running).toMatchObject({ state: "running", terminal: expect.any(String) });
    return running.terminal!;
  }, wait);
  await advance(15 * 86_400_000);
  const during = await client.call("worktrees.cleanupPlan", {});
  expect(during.skipped).toContainEqual(expect.objectContaining({ session, reason: "terminal" }));
  await client.call("terminals.input", { terminal, data: "ok\r" });
  await vi.waitFor(async () => expect((await setup()).state).toBe("succeeded"), wait);
  expect((await client.call("terminals.list", { target: { session } })).terminals).toMatchObject([
    { id: terminal, state: "exited" },
  ]);
  const { plan, proposed } = await client.call("worktrees.cleanupPlan", {});
  expect(proposed.map((item) => item.session)).toContain(session);
  const { results } = await client.call("worktrees.cleanUp", {
    plan,
    remove: [session],
    deleteBranches: [],
  });
  expect(results).toMatchObject([{ session, outcome: "removed" }]);
  expect(existsSync(tree)).toBe(false);
});

test("cleanup leaves a worktree alone while a program from its finished setup runs there", async () => {
  const first = await scene();
  const { project, make, env } = first;
  let { client, advance } = first;
  const up = join(home, "up");
  const serve = `setsid sh -c 'touch ${up}; exec sleep 777' </dev/null >/dev/null 2>&1 & until test -e ${up}; do sleep 0.1; done`;
  await client.call("projects.setTrust", { project: project.id, trust: "trusted" });
  await client.call("projects.setChoices", {
    project: project.id,
    commands: [{ name: "Serve", line: serve, setup: true }],
  });
  const { session, folder: tree } = await make("prepared");
  const target = { session };
  const terminal = await vi.waitFor(async () => {
    await advance(50);
    const { setup } = await client.call("sessions.worktreeSetup", target);
    expect(setup).toMatchObject({ state: "succeeded", terminal: expect.any(String) });
    return setup!.terminal!;
  }, wait);
  const programs = () => programsOf(new Set([terminal]), terminalVariable);
  const end = async () => {
    for (const { pid } of programs()) process.kill(pid, "SIGKILL");
    await vi.waitFor(() => expect(programs()).toEqual([]), wait);
  };
  const held = expect.stringMatching(/^A program that setup started still runs, process \d+\./);
  const expectHeld = async () => {
    expect(programs()).toHaveLength(1);
    const { skipped, proposed } = await client.call("worktrees.cleanupPlan", {});
    expect(skipped).toContainEqual(
      expect.objectContaining({ session, reason: "terminal", message: held }),
    );
    expect(proposed.map((item) => item.session)).not.toContain(session);
  };
  const cleanUp = async (plan: string) =>
    (await client.call("worktrees.cleanUp", { plan, remove: [session], deleteBranches: [] }))
      .results;
  const propose = async () => {
    const { plan, proposed } = await client.call("worktrees.cleanupPlan", {});
    expect(proposed.map((item) => item.session)).toContain(session);
    return plan;
  };
  await advance(15 * 86_400_000);
  await expectHeld();

  const byHand = [];
  for (let i = 0; i < 8; i++)
    byHand.push(await client.call("terminals.create", { target, cols: 80, rows: 24 }));
  for (const { terminal: open } of byHand)
    await client.call("terminals.close", { terminal: open.id });
  expect((await client.call("terminals.list", { target })).terminals).toEqual([]);
  await expectHeld();

  await stop(first.server);
  await start("worktree-cleanup", env);
  ({ client } = await connect());
  advance = async (ms) => {
    writeFileSync(join(home, "advance"), String(ms));
    await client.call("ping", {});
  };
  await advance(40 * 86_400_000);
  await expectHeld();

  await end();
  const plan = await propose();
  const late = spawn("sleep", ["777"], {
    detached: true,
    stdio: "ignore",
    env: { ...env, [terminalVariable]: terminal },
  });
  await once(late, "spawn");
  expect(await cleanUp(plan)).toMatchObject([
    { session, outcome: "refused", code: "session_busy", message: held },
  ]);
  expect(existsSync(tree)).toBe(true);
  await end();
  expect(await cleanUp(await propose())).toMatchObject([{ session, outcome: "removed" }]);
  expect(existsSync(tree)).toBe(false);
});

test("a failed archive command leaves one notice, a private change notification and a worktree ready for cleaning", async () => {
  const {
    client,
    peer,
    project,
    advance,
    merged: { session },
  } = await scene();
  await client.call("projects.setTrust", { project: project.id, trust: "trusted" });
  await client.call("projects.setChoices", {
    project: project.id,
    commands: [
      { name: "Stop services", line: "echo bright-lighthouse >&2; exit 4", cleanup: true },
    ],
  });
  await client.call("sessions.rename", { session, title: "Receipt layout" });
  await client.call("notifications.subscribe", {});
  await client.call("sessions.archive", { session, archived: true });
  const changes = await vi.waitFor(async () => {
    await advance(50);
    const sent = peer.events.flatMap((event) =>
      event.name === "notifications.sent" && event.data.notification.change
        ? [event.data.notification]
        : [],
    );
    expect(sent).toHaveLength(1);
    return sent;
  }, wait);
  expect(changes).toMatchObject([
    {
      change: expect.any(String),
      cause: "worktree-cleanup-failed",
      request: null,
      title: "Worktree cleanup failed",
      text: "Open “Receipt layout” in Archived.",
    },
  ]);
  expect(JSON.stringify(changes)).not.toContain("bright-lighthouse");
  expect(await timeline(peer, session)).toMatchObject([
    {
      kind: "notice",
      text: expect.stringMatching(/Stop services.*code 4[\s\S]*bright-lighthouse/),
    },
  ]);
  expect((await client.call("terminals.list", { target: { session } })).terminals).toEqual([]);
  expect(
    (await client.call("worktrees.cleanupPlan", {})).proposed.map((entry) => entry.session),
  ).toContain(session);
});

function packages(tree: string) {
  write(tree, ".gitignore", "node_modules/\n");
  write(tree, "node_modules/package", Buffer.alloc(51000000, 42));
}

test.each(["agent", "terminal", "command"])(
  "a late %s protects packages during review and cleanup",
  async (activity) => {
    const { client, dirty, project, advance } = await scene();
    const { session } = dirty;
    const command = { name: "Wait", line: "read answer" };
    await client.call("projects.setTrust", { project: project.id, trust: "trusted" });
    await client.call("projects.setChoices", { project: project.id, commands: [command] });
    packages(dirty.folder);
    const plan = () => client.call("worktrees.cleanupPlan", {});
    const review = await plan();
    expect(review.skipped.find((item) => item.session === session)?.caches).toBeDefined();
    if (activity === "agent") await client.call("sessions.send", { session, text: "slow" });
    else {
      let opened = false;
      const creating = client
        .call("terminals.create", {
          target: { session },
          cols: 80,
          rows: 24,
          ...(activity === "command" && { command }),
        })
        .then(({ terminal }) => {
          opened = true;
          expect(terminal.state).toBe("running");
        });
      await Promise.all([
        creating,
        vi.waitFor(async () => {
          await advance(50);
          expect(opened).toBe(true);
        }, wait),
      ]);
    }
    const cleaned = await client.call("worktrees.cleanCaches", {
      plan: review.plan,
      sessions: [session],
    });
    expect(cleaned.results[0]?.outcome).not.toBe("cleaned");
    expect((await plan()).skipped.find((item) => item.session === session)?.caches).toBeUndefined();
    expect(existsSync(join(dirty.folder, "node_modules/package"))).toBe(true);
  },
);

test("an archived cleanup keeps its notice and only a new approved setup can consume it", async () => {
  const { client, project, make, advance, peer } = await scene();
  const command = { name: "Install", line: "pwd", setup: true };
  await client.call("projects.setTrust", { project: project.id, trust: "trusted" });
  const approve = (enabled: boolean) =>
    client.call("projects.setChoices", { project: project.id, commands: enabled ? [command] : [] });
  await approve(true);
  const { session, folder: tree } = await make("packages");
  const read = () => client.call("sessions.worktreeSetup", { session });
  await vi.waitFor(async () => {
    await advance(50);
    expect((await read()).setup?.state).toBe("succeeded");
  }, wait);
  packages(tree);
  await client.call("sessions.archive", { session, archived: true });
  await advance(15 * 86400000);
  const { plan } = await client.call("worktrees.cleanupPlan", {});
  const clean = () => client.call("worktrees.cleanCaches", { plan, sessions: [session] });
  expect((await clean()).results[0]?.outcome).toBe("cleaned");
  await refusal(clean());
  const { pendingCleanup } = await read();
  expect(pendingCleanup).toBeTruthy();
  expect(await timeline(peer, session)).toMatchObject([
    { kind: "notice", cacheCleanup: pendingCleanup, text: expect.stringContaining("node_modules") },
  ]);
  await client.call("sessions.archive", { session, archived: false });
  const run = () =>
    client.call("sessions.setupAfterCleanup", { session, cacheCleanup: pendingCleanup! });
  await approve(false);
  expect(await refusal(run())).toMatchObject({ code: "not_allowed" });
  await approve(true);
  const first = await run();
  expect(first.setup?.cacheCleanup).toBe(pendingCleanup);
  expect(first.setup?.steps.find((step) => step.kind === "agent")?.state).toBe("skipped");
  await refusal(run());
  await vi.waitFor(async () => {
    await advance(50);
    expect((await read()).setup?.state).toBe("succeeded");
  }, wait);
  expect((await read()).pendingCleanup).toBeUndefined();
  await refusal(run());
  expect(await timeline(peer, session)).toHaveLength(1);
});
