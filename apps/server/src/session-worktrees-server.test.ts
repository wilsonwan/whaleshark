import { randomUUID } from "node:crypto";
import { watch, existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { errorCode, type SessionEntity } from "@whaleshark/protocol";
import { describe, expect, test, vi } from "vite-plus/test";
import { latestVersion, migrations } from "./migrations.ts";
import { git, commitAll, initRepository, testGitEnvironment, write } from "./git-test-support.ts";
import {
  connect,
  addProject as addFolder,
  dataDir,
  entityData,
  folder,
  home,
  known,
  refusal,
  root,
  start,
  startSession,
  stop,
  timeline,
  turn,
} from "./test-session-server.ts";
import {
  addProject,
  createTerminal,
  startTerminalServer,
  terminalClient,
  useTerminalServers,
} from "./terminals/test-terminal-server.ts";
import { isAlive } from "./terminals/test-terminals.ts";
import type { ProtocolClient } from "./test-support.ts";

vi.setConfig({ testTimeout: 120_000 });

useTerminalServers();

function serverEnvironment(): Record<string, string> {
  return {
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: join(home, ".gitconfig"),
    WHALESHARK_TERMINAL_HOST: "detached",
  };
}

function repository(): void {
  const env = { ...testGitEnvironment(root), GIT_CONFIG_GLOBAL: join(home, ".gitconfig") };
  initRepository(env, folder);
  write(folder, ".gitignore", ".env\n");
  write(folder, "a.txt", "one\n");
  commitAll(env, folder, "first");
  write(folder, ".env", "SECRET=1\n");
}

async function startInWorktree(client: ProtocolClient, project: string) {
  return client.client.call("sessions.start", {
    project,
    agent: "fake",
    worktree: { base: { kind: "current" }, hint: "Fix login" },
  });
}

describe("a session in a worktree, on a running server", () => {
  test("starts in a new worktree, runs its agent and terminals there, and is removed after a check", async () => {
    repository();
    await startTerminalServer({ ...serverEnvironment(), SHELL: "/bin/sh" });
    const client = await connect();
    const terminals = await terminalClient();
    const project = await addProject(terminals, folder);
    const { session, copied } = await startInWorktree(client, project);
    const file = await client.client.call("files.read", {
      target: { session: session.id },
      path: "a.txt",
    });
    expect(file.content).toMatchObject({ kind: "text", text: "one\n" });
    expect(copied).toEqual({ files: 1, bytes: 9, skipped: [], skippedCount: 0, limit: null });
    expect((await entityData(client, "session", session.id)).worktree).toEqual({
      branch: "whaleshark/fix-login",
      state: "ready",
    });
    const details = await client.client.call("sessions.worktree", { session: session.id });
    expect(details).toMatchObject({
      folder: join(dataDir, "worktrees", "project", "whaleshark-fix-login"),
      branch: "whaleshark/fix-login",
      state: "ready",
    });
    expect(details.sessionFolder).toBe(details.folder);
    expect(await client.client.call("sessions.worktreeSetup", { session: session.id })).toEqual({
      setup: null,
    });
    expect(await turn(client, session.id, "folder")).toBe("done");
    const said = known(await timeline(client, session.id)).flatMap((item) =>
      item.kind === "agent" ? [item.text] : [],
    );
    expect(said).toEqual([`Working in ${details.sessionFolder}`]);
    const terminal = await createTerminal(terminals, { session: session.id });
    expect(terminal.folder).toBe(details.sessionFolder);
    const command = { name: "Folder", line: "pwd" };
    await client.client.call("projects.setChoices", { project, commands: [command] });
    const saved = await client.client.call("terminals.create", {
      target: { session: session.id },
      command,
      cols: 80,
      rows: 24,
    });
    await terminals.client.call("terminals.attach", { terminal: saved.terminal.id, transfer: 1 });
    await terminals.waitForText(1, details.sessionFolder);
    await client.client.call("terminals.close", { terminal: saved.terminal.id });

    const { fingerprint } = await client.client.call("worktrees.check", { session: session.id });
    expect(
      await client.client.call("worktrees.remove", { session: session.id, fingerprint }),
    ).toEqual({ removed: true });
    expect(existsSync(details.folder)).toBe(false);
    expect((await terminals.client.call("terminals.list", {})).terminals).toEqual([]);
    expect((await entityData(client, "session", session.id)).worktree).toEqual({
      branch: "whaleshark/fix-login",
      state: "removed",
    });
    expect(
      await refusal(client.client.call("sessions.send", { session: session.id, text: "go" })),
    ).toEqual({
      code: errorCode.worktreeRemoved,
      message: "This session's worktree was removed. Start a new session to keep working",
    });
  });
});

describe("migration 12", () => {
  test("a database at version 11 is backed up and migrated, and its sessions have no worktree", async () => {
    const old = await start("real-eleven", serverEnvironment());
    await stop(old);
    const project = "4c1d2e3f-5a6b-4c7d-8e9f-0a1b2c3d4e5f";
    const sessions = [
      "6f1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d",
      "7a2c3d4e-5f6a-4b7c-9d8e-0f1a2b3c4d5e",
    ];
    const dbPath = join(dataDir, "server.db");
    const db = new DatabaseSync(dbPath);
    expect(db.prepare("PRAGMA user_version").get()?.user_version).toBe(11);
    db.prepare(
      "INSERT INTO projects (id, name, path, trust) VALUES (?, 'project', ?, 'trusted')",
    ).run(project, folder);
    for (const session of sessions) {
      db.prepare(
        "INSERT INTO sessions (id, project_id, agent, title, state, created, last_activity, seq) VALUES (?, ?, 'fake', 'A title', 'done', 1, 1, 4)",
      ).run(session, project);
    }
    db.close();

    const server = await start("sessions", serverEnvironment());
    expect(server.stderr()).toContain("Running migration 12: add the worktrees of sessions");
    const backups = readdirSync(join(dataDir, "backups"));
    expect(backups).toEqual([expect.stringMatching(/^server-v11-\d{8}T\d{6}Z\.db$/)]);
    const backup = new DatabaseSync(join(dataDir, "backups", backups[0] ?? ""), { readOnly: true });
    expect(backup.prepare("PRAGMA user_version").get()?.user_version).toBe(11);
    backup.close();

    const client = await connect();
    const { entities } = await client.client.call("directory.subscribe", {});
    const migrated = entities.filter(
      (entity): entity is SessionEntity => entity.kind === "session",
    );
    expect(migrated.map((entity) => [entity.id, entity.data.worktree])).toEqual(
      sessions.map((session) => [session, null]),
    );
    const stored = new DatabaseSync(dbPath, { readOnly: true });
    expect(stored.prepare("PRAGMA user_version").get()?.user_version).toBe(
      latestVersion(migrations),
    );
    expect(stored.prepare("SELECT DISTINCT worktree_id FROM sessions").all()).toEqual([
      { worktree_id: null },
    ]);
    expect(stored.prepare("SELECT count(*) AS count FROM worktrees").get()).toEqual({ count: 0 });
    stored.close();
  });
});

describe("automatic setup in a new worktree", () => {
  const serve = () => startTerminalServer({ ...serverEnvironment(), SHELL: "/bin/sh" });
  const setup = async (client: ProtocolClient, session: string) =>
    (await client.client.call("sessions.worktreeSetup", { session })).setup!;
  const wait = { timeout: 20_000 };
  const command = (line: string) => ({
    name: "Prepare",
    line,
    page: "http://localhost:3000/",
    setup: true,
  });
  const withChildren =
    "sleep 300 & echo $! > child; setsid sh -c 'trap \"\" TERM; echo $$ > detached; exec sleep 300' </dev/null >/dev/null 2>&1 & wait";
  const childrenOf = (tree: string) =>
    vi.waitFor(() => {
      const ids = ["child", "detached"].map((name) =>
        Number(readFileSync(join(tree, name), "utf8").trim()),
      );
      expect(ids.every(isAlive)).toBe(true);
      return ids;
    }, wait);
  const approve = (client: ProtocolClient, project: string, line: string) =>
    client.client.call("projects.setChoices", { project, commands: [command(line)] });

  test.each(["failed", "cancelled"])(
    "a %s setup holds the original message across reconnect until a corrected retry succeeds",
    async (outcome) => {
      repository();
      await serve();
      const client = await connect();
      const project = await addProject(await terminalClient(), folder);
      const first = { ...command("read answer; exit 3"), waitForSetup: true };
      await client.client.call("projects.setChoices", { project, commands: [first] });
      const {
        session: { id: session },
      } = await startInWorktree(client, project);
      const tree = await client.client.call("sessions.worktree", { session });
      const { attachment } = await client.client.upload({
        name: "plan.txt",
        bytes: Buffer.from("plan"),
      });
      await client.client.call("sessions.send", {
        session,
        text: "attachments",
        attachments: [attachment.id],
      });
      const action = { session, attempt: (await setup(client, session)).attempt };
      const terminal = await vi.waitFor(async () => {
        const running = await setup(client, session);
        expect(running.terminal).toBeDefined();
        expect(running.steps.at(-1)?.state).toBe("pending");
        return running.terminal!;
      }, wait);
      client.close();
      const back = await connect();
      if (outcome === "cancelled") await back.client.call("sessions.cancelWorktreeSetup", action);
      else await back.client.call("terminals.input", { terminal, data: "go\r" });
      await vi.waitFor(async () => {
        const stopped = await setup(back, session);
        expect(stopped.state).toBe(outcome);
        if (outcome === "failed") expect(stopped.exitCode).toBe(3);
        expect(stopped.steps.at(-1)?.state).toBe("pending");
      }, wait);
      const items = async () => known(await timeline(back, session));
      expect(await items()).toMatchObject([
        { kind: "user", text: "attachments", attachments: [{ id: attachment.id }] },
      ]);
      expect(
        await refusal(back.client.call("sessions.send", { session, text: "later" })),
      ).toMatchObject({ code: errorCode.sessionBusy });
      await back.client.call("projects.setChoices", {
        project,
        commands: [{ ...first, setup: false, waitForSetup: false }],
      });
      expect(await refusal(back.client.call("sessions.retryWorktreeSetup", action))).toMatchObject({
        code: errorCode.notAllowed,
      });
      await approve(back, project, "echo ready");
      const retry = (await back.client.call("sessions.retryWorktreeSetup", action)).setup!;
      expect(retry.attempt).not.toBe(action.attempt);
      expect(retry.waitForSetup).toBe(true);
      for (const method of ["sessions.retryWorktreeSetup", "sessions.cancelWorktreeSetup"] as const)
        expect(await refusal(back.client.call(method, action))).toMatchObject({
          code: errorCode.conflict,
        });
      await vi.waitFor(
        async () => expect((await entityData(back, "session", session)).state).toBe("done"),
        wait,
      );
      expect(await back.client.call("sessions.worktree", { session })).toEqual(tree);
      const delivered = await items();
      expect(delivered.filter((item) => item.kind === "user")).toHaveLength(1);
      expect(delivered.filter((item) => item.kind === "agent")).toMatchObject([
        { text: expect.stringContaining("plan.txt 4") },
      ]);
      expect((await setup(back, session)).steps.at(-1)?.state).toBe("succeeded");
    },
  );

  test.each([0, 3])(
    "restores after cleanup and delivers once when setup exits %i",
    async (code) => {
      repository();
      await start("worktree-cleanup", { ...serverEnvironment(), SHELL: "/bin/sh" });
      const project = await addProject(await terminalClient(), folder);
      const client = await connect();
      const advance = async (ms: number) => {
        writeFileSync(join(home, "advance"), String(ms));
        await client.client.call("ping", {});
      };
      const runs = join(root, "setup-runs");
      await approve(client, project, `pwd >> "${runs}"`);
      const {
        session: { id },
      } = await startInWorktree(client, project);
      const tree = await client.client.call("sessions.worktree", { session: id });
      const first = await vi.waitFor(async () => {
        await advance(50);
        const attempt = await setup(client, id);
        expect(attempt.state).toBe("succeeded");
        return attempt.attempt;
      }, wait);
      await client.client.call("sessions.archive", { session: id, archived: true });
      await advance(15 * 86_400_000);
      const { plan, proposed } = await client.client.call("worktrees.cleanupPlan", {});
      expect(proposed.map((row) => row.session)).toContain(id);
      const { results } = await client.client.call("worktrees.cleanUp", {
        plan,
        remove: [id],
        deleteBranches: [],
      });
      expect(results).toMatchObject([{ outcome: "removed" }]);
      const archived = await client.client.call("sessions.get", { sessions: [id] });
      expect(archived.sessions[0]?.data.worktree).toMatchObject({
        state: "removed",
        cleaned: true,
      });
      expect(existsSync(tree.folder)).toBe(false);
      const line = `test -f .env || exit 9; pwd >> "${runs}"; exit ${code}`;
      await approve(client, project, line);
      const older = await connect(undefined, "worktree-restore");
      expect(
        (await refusal(older.client.call("sessions.send", { session: id, text: "folder" }))).code,
      ).toBe(errorCode.worktreeRemoved);
      expect(existsSync(tree.folder)).toBe(false);
      expect(await turn(client, id, "folder")).toBe("done");
      const second = await vi.waitFor(async () => {
        await advance(50);
        const attempt = await setup(client, id);
        expect(attempt.attempt).not.toBe(first);
        expect(attempt).toMatchObject({
          state: code === 0 ? "succeeded" : "failed",
          exitCode: code,
          command: { line },
        });
        return attempt.attempt;
      }, wait);
      expect(readFileSync(runs, "utf8").trim().split("\n")).toEqual([
        tree.sessionFolder,
        tree.sessionFolder,
      ]);
      const back = await connect();
      expect((await setup(back, id)).attempt).toBe(second);
      const items = known(await timeline(back, id));
      expect(items.filter((item) => item.kind === "user")).toHaveLength(1);
      expect(items.flatMap((item) => (item.kind === "agent" ? [item.text] : []))).toEqual([
        `Working in ${tree.sessionFolder}`,
      ]);
      const notices = items.filter(
        (item) => item.kind === "notice" && item.text.startsWith("Restored the worktree"),
      );
      expect(notices).toHaveLength(1);
      expect(items.indexOf(notices[0]!)).toBeLessThan(
        items.findIndex((item) => item.kind === "agent"),
      );
    },
  );

  test("starts once in the project subfolder, keeps the first turn and retries there after a restart", async () => {
    repository();
    const env = { ...testGitEnvironment(root), GIT_CONFIG_GLOBAL: join(home, ".gitconfig") };
    write(folder, "app/main.txt", "app");
    commitAll(env, folder, "include app");
    write(folder, "app/.env", "SAMPLE=1\n");
    const server = await serve();
    const owner = await terminalClient();
    const project = await addProject(owner, join(folder, "app"));
    const client = await connect();
    const line =
      "test -f .env || exit 4; pwd >> runs; echo first; read answer; echo second; read answer; exit 3";
    await approve(client, project, line);
    const older = await connect(undefined, "worktree-setup");
    const {
      session: { id },
    } = await startInWorktree(older, project);
    const target = { session: id };
    const tree = await client.client.call("sessions.worktree", target);
    expect(tree.sessionFolder).toBe(join(tree.folder, "app"));
    const runs = () => readFileSync(join(tree.sessionFolder, "runs"), "utf8").trim().split("\n");
    const first = await setup(client, id);
    expect(first.command).toEqual({ name: "Prepare", line });
    expect(await turn(older, id, "folder")).toBe("done");
    await vi.waitFor(async () => {
      const running = await setup(client, id);
      expect(running).toMatchObject({
        attempt: first.attempt,
        state: "running",
        terminal: expect.any(String),
        steps: [
          { kind: "fetch", state: "skipped" },
          { kind: "checkout", state: "succeeded", elapsedMs: expect.any(Number) },
          { kind: "copy", state: "succeeded", elapsedMs: expect.any(Number) },
          { kind: "submodules", state: "skipped" },
          { kind: "setup", state: "running" },
          { kind: "agent", state: "succeeded", elapsedMs: expect.any(Number) },
        ],
      });
    }, wait);
    const terminal = (await setup(client, id)).terminal!;
    const read = async (peer: ProtocolClient) =>
      (await peer.client.call("terminals.read", { target, terminal })).lines;
    await vi.waitFor(async () => expect(await read(client)).toContain("first"), wait);
    expect(runs()).toEqual([tree.sessionFolder]);
    await client.client.call("terminals.input", { terminal, data: "ok\r" });
    await vi.waitFor(async () => expect(await read(client)).toContain("second"), wait);
    owner.close();
    older.close();
    client.close();
    await stop(server);
    await serve();
    const back = await connect();
    expect(await setup(back, id)).toMatchObject({
      attempt: first.attempt,
      terminal,
      state: "running",
    });
    expect(await read(back)).toContain("second");
    expect(await turn(back, id, "folder")).toBe("done");
    expect(runs()).toEqual([tree.sessionFolder]);
    await back.client.call("terminals.input", { terminal, data: "ok\r" });
    await vi.waitFor(
      async () =>
        expect(await setup(back, id)).toMatchObject({
          state: "failed",
          terminal,
          exitCode: 3,
          ended: expect.any(Number),
        }),
      wait,
    );
    const failed = { session: id, attempt: first.attempt };
    await back.client.call("projects.setChoices", {
      project,
      commands: [{ ...command(line), setup: false }],
    });
    expect(await refusal(back.client.call("sessions.retryWorktreeSetup", failed))).toMatchObject({
      code: errorCode.notAllowed,
      message: expect.stringMatching(/approved/),
    });
    const corrected = "pwd >> runs; echo ready";
    await approve(back, project, corrected);
    const retry = back.client.call("sessions.retryWorktreeSetup", failed);
    const concurrent = refusal(back.client.call("sessions.retryWorktreeSetup", failed));
    const second = (await retry).setup!;
    expect(await concurrent).toMatchObject({ code: errorCode.conflict });
    expect(second.attempt).not.toBe(first.attempt);
    expect(second.command).toEqual({ name: "Prepare", line: corrected });
    expect(await refusal(back.client.call("sessions.cancelWorktreeSetup", failed))).toMatchObject({
      code: errorCode.conflict,
    });
    await vi.waitFor(
      async () =>
        expect(await setup(back, id)).toMatchObject({
          state: "succeeded",
          exitCode: 0,
          attempt: second.attempt,
        }),
      wait,
    );
    expect(runs()).toEqual([tree.sessionFolder, tree.sessionFolder]);
    expect(await back.client.call("sessions.worktree", target)).toEqual(tree);
    expect((await back.client.call("terminals.list", { target })).terminals).toHaveLength(2);
    const messages = known(await timeline(back, id)).filter((item) => item.kind === "user");
    expect(messages).toMatchObject([{ text: "folder" }, { text: "folder" }]);
  });

  test("cancelling setup stops both ordinary and detached children and leaves the branch and agent usable", async () => {
    repository();
    await serve();
    const client = await connect();
    const project = await addProject(await terminalClient(), folder);
    await approve(client, project, withChildren);
    const {
      session: { id },
    } = await startInWorktree(client, project);
    const target = { session: id };
    const before = await client.client.call("sessions.worktree", target);
    const pids = await childrenOf(before.sessionFolder);
    expect(await turn(client, id, "folder")).toBe("done");
    const running = await setup(client, id);
    const action = { ...target, attempt: running.attempt };
    expect(await client.client.call("sessions.cancelWorktreeSetup", action)).toMatchObject({
      setup: {
        state: "cancelled",
        reason: expect.stringMatching(/background may still be running/),
      },
    });
    expect(pids.some(isAlive)).toBe(false);
    expect(await client.client.call("sessions.worktree", target)).toEqual(before);
    expect(await turn(client, id, "folder")).toBe("done");
    expect(known(await timeline(client, id)).filter((item) => item.kind === "user")).toMatchObject([
      { text: "folder" },
      { text: "folder" },
    ]);
    await approve(client, project, "echo ready");
    await client.client.call("sessions.retryWorktreeSetup", action);
    await vi.waitFor(async () => expect((await setup(client, id)).state).toBe("succeeded"), wait);
  });

  test.each(["archiving the session", "removing the worktree"])(
    "%s during setup stops its ordinary and detached children",
    async (action) => {
      repository();
      await serve();
      const client = await connect();
      const project = await addProject(await terminalClient(), folder);
      await approve(client, project, withChildren);
      const {
        session: { id: session },
      } = await startInWorktree(client, project);
      const tree = await client.client.call("sessions.worktree", { session });
      const pids = await childrenOf(tree.sessionFolder);
      if (action === "archiving the session")
        await client.client.call("sessions.archive", { session, archived: true });
      else {
        const { fingerprint } = await client.client.call("worktrees.check", { session });
        expect(
          await client.client.call("worktrees.remove", { session, fingerprint }),
        ).toMatchObject({ removed: true });
      }
      expect(pids.filter(isAlive)).toEqual([]);
      expect(
        (await client.client.call("terminals.list", { target: { session } })).terminals,
      ).toEqual([]);
    },
  );

  test("a terminal opens by hand after setup finished in 33 worktrees", async () => {
    repository();
    await serve();
    const client = await connect();
    const project = await addProject(await terminalClient(), folder);
    await approve(client, project, "echo ready");
    let session = "";
    for (let i = 0; i < 33; i++) {
      session = (await startInWorktree(client, project)).session.id;
      await vi.waitFor(
        async () => expect(await setup(client, session)).toMatchObject({ state: "succeeded" }),
        wait,
      );
    }
    const terminal = await createTerminal(await terminalClient(), { session });
    expect(terminal.state).toBe("running");
  });

  test("retries and terminals by hand release only finished setup terminals that nobody has open", async () => {
    repository();
    await serve();
    const client = await connect();
    const owner = await terminalClient();
    const project = await addProject(owner, folder);
    await approve(client, project, "echo failing; exit 3");
    const {
      session: { id: session },
    } = await startInWorktree(client, project);
    const target = { session };
    const list = async () =>
      (await client.client.call("terminals.list", { target })).terminals.map(({ id }) => id);
    const failed = (attempt?: string) =>
      vi.waitFor(async () => {
        const last = await setup(client, session);
        expect(last).toMatchObject({ state: "failed", exitCode: 3 });
        expect(last.attempt).not.toBe(attempt);
        return last;
      }, wait);
    let last = await failed();
    const viewed = last.terminal!;
    await owner.client.call("terminals.attach", { terminal: viewed, transfer: 1 });
    const byHand = await createTerminal(owner, target);
    await owner.client.call("terminals.input", { terminal: byHand.id, data: "exit\r" });
    await vi.waitFor(
      async () =>
        expect((await client.client.call("terminals.list", { target })).terminals[1]!.state).toBe(
          "exited",
        ),
      wait,
    );
    for (let i = 0; i < 9; i++) {
      const { attempt } = last;
      await client.client.call("sessions.retryWorktreeSetup", { session, attempt });
      last = await failed(attempt);
    }
    const kept = await list();
    expect(kept).toHaveLength(8);
    expect(kept).toEqual(expect.arrayContaining([viewed, byHand.id, last.terminal]));
    const { lines } = await client.client.call("terminals.read", {
      target,
      terminal: last.terminal!,
    });
    expect(lines).toContain("failing");
    for (let i = 0; i < 6; i++) await createTerminal(owner, target);
    expect(await refusal(createTerminal(owner, target))).toMatchObject({
      code: errorCode.tooManyTerminals,
    });
    expect(await list()).toEqual(expect.arrayContaining([viewed, byHand.id]));
    const gone = await setup(client, session);
    expect(gone.terminal).toBeUndefined();
    expect(gone.reason).toBe("The command exited with code 3. The setup output is no longer kept.");
  });

  test.each(["ask", "full-access"] as const)(
    "an initiating agent with %s creates the worktree and starts its turn",
    async (mode) => {
      repository();
      await serve();
      const client = await connect();
      const project = await addProject(await terminalClient(), folder);
      await approve(client, project, "pwd > prepared");
      const caller = await startSession(client, "fake", project, mode);
      expect(await turn(client, caller, "tools-launch-worktree")).toBe("done");
      const { entities } = await client.client.call("directory.subscribe", {});
      const child = entities
        .filter((entry): entry is SessionEntity => entry.kind === "session")
        .find((entry) => entry.data.startedBy === caller)!;
      const { sessionFolder } = await client.client.call("sessions.worktree", {
        session: child.id,
      });
      expect(known(await timeline(client, child.id))).toContainEqual(
        expect.objectContaining({ kind: "agent", text: "Working in " + sessionFolder }),
      );
      if (mode === "ask") {
        expect(await setup(client, child.id)).toMatchObject({
          state: "skipped",
          reason: expect.stringMatching(/full access/),
        });
        expect(existsSync(join(sessionFolder, "prepared"))).toBe(false);
      } else {
        await vi.waitFor(
          async () => expect((await setup(client, child.id)).state).toBe("succeeded"),
          wait,
        );
        expect(readFileSync(join(sessionFolder, "prepared"), "utf8").trim()).toBe(sessionFolder);
      }
    },
  );
});

const choices = [
  { agent: "fake", model: "fake-small" },
  { agent: "other", model: "fake-small" },
  { agent: "fake", model: "fake-large" },
];
test("comparison pins a moving branch, records each choice and survives retries and restart", async () => {
  repository();
  const env = testGitEnvironment(root);
  const head = () => git(env, folder, "rev-parse", "HEAD").trim();
  const commit = head();
  git(env, folder, "branch", "source", commit);
  write(folder, "a.txt", "two");
  commitAll(env, folder, "next");
  const server = await start("switch-agent", serverEnvironment());
  const client = await connect();
  const project = await addFolder(client);
  const request = {
    project,
    key: randomUUID(),
    base: { kind: "local" as const, branch: "source" },
    choices,
    text: "folder",
  };
  const heads = join(folder, ".git", "refs", "heads");
  let moved = false;
  const observer = watch(heads, () => {
    if (moved || !existsSync(join(heads, "whaleshark"))) return;
    moved = true;
    git(env, folder, "branch", "-f", "source", head());
  });
  const compare = () => client.client.call("sessions.startComparison", request);
  const result = await compare().finally(() => observer.close());
  expect(moved).toBe(true);
  expect(result.results).toHaveLength(3);
  expect(await compare()).toEqual(result);
  const branches = new Set(),
    folders = new Set();
  for (const [i, row] of result.results.entries()) {
    if (row.state !== "started") throw new Error(row.error.message);
    const details = await client.client.call("sessions.worktree", { session: row.session });
    expect(details.base).toEqual({ given: request.base, commit });
    branches.add(details.branch);
    folders.add(details.folder);
    expect(git(env, details.folder, "rev-parse", "HEAD").trim()).toBe(commit);
    const users = known(await timeline(client, row.session)).filter((item) => item.kind === "user");
    expect(users).toMatchObject([{ text: request.text }]);
    expect((await entityData(client, "session", row.session)).comparison).toEqual({
      id: request.key,
      ...choices[i],
    });
  }
  expect(branches.size).toBe(3);
  expect(folders.size).toBe(3);
  await stop(server);
  await start("switch-agent", serverEnvironment());
  const again = await connect();
  expect(await again.client.call("sessions.startComparison", request)).toEqual(result);
  for (const [i, row] of result.results.entries())
    if (row.state === "started")
      expect((await entityData(again, "session", row.session)).comparison).toEqual({
        id: request.key,
        ...choices[i],
      });
  const partial = await again.client.call("sessions.startComparison", {
    ...request,
    key: randomUUID(),
    choices: [choices[0]!, { agent: "missing", model: "small" }, choices[2]!],
  });
  expect(partial.results.map((row) => row.state)).toEqual(["started", "not-started", "started"]);
});
test("a plain folder cannot start any comparison member", async () => {
  await start("switch-agent", serverEnvironment());
  const client = await connect();
  const project = await addFolder(client);
  const answer = await client.client.call("sessions.startComparison", {
    key: randomUUID(),
    project,
    base: { kind: "current" },
    text: "folder",
    choices,
  });
  expect(answer.results.map((row) => row.state)).toEqual(choices.map(() => "not-started"));
});
