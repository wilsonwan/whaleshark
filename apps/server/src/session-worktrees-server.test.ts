import { existsSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { errorCode, type SessionEntity } from "@whaleshark/protocol";
import { describe, expect, test, vi } from "vite-plus/test";
import { latestVersion, migrations } from "./migrations.ts";
import { commitAll, initRepository, testGitEnvironment, write } from "./git-test-support.ts";
import {
  connect,
  dataDir,
  entityData,
  folder,
  home,
  known,
  refusal,
  root,
  start,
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
    await startTerminalServer(serverEnvironment());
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
      branch: "ws/fix-login",
      state: "ready",
    });
    const details = await client.client.call("sessions.worktree", { session: session.id });
    expect(details).toMatchObject({
      folder: join(dataDir, "worktrees", "project", "ws-fix-login"),
      branch: "ws/fix-login",
      state: "ready",
    });
    expect(details.sessionFolder).toBe(details.folder);
    expect(await turn(client, session.id, "folder")).toBe("done");
    const said = known(await timeline(client, session.id)).flatMap((item) =>
      item.kind === "agent" ? [item.text] : [],
    );
    expect(said).toEqual([`Working in ${details.sessionFolder}`]);
    const terminal = await createTerminal(terminals, { session: session.id });
    expect(terminal.folder).toBe(details.sessionFolder);

    const { fingerprint } = await client.client.call("worktrees.check", { session: session.id });
    expect(
      await client.client.call("worktrees.remove", { session: session.id, fingerprint }),
    ).toEqual({ removed: true });
    expect(existsSync(details.folder)).toBe(false);
    expect((await terminals.client.call("terminals.list", {})).terminals).toEqual([]);
    expect((await entityData(client, "session", session.id)).worktree).toEqual({
      branch: "ws/fix-login",
      state: "removed",
    });
    expect(
      await refusal(client.client.call("sessions.send", { session: session.id, text: "go" })),
    ).toEqual({
      code: errorCode.worktreeRemoved,
      message: "This session's worktree was removed. Start a new session to keep working",
    });
  });

  test("a worktree deleted while the server was stopped shows missing after it starts again", async () => {
    repository();
    const server = await start("sessions", serverEnvironment());
    let client = await connect();
    const project = (await client.client.call("projects.add", { path: folder })).project.id;
    await client.client.call("projects.setTrust", { project, trust: "trusted" });
    const { session } = await startInWorktree(client, project);
    const { folder: made } = await client.client.call("sessions.worktree", {
      session: session.id,
    });
    await stop(server);
    rmSync(made, { recursive: true });
    await start("sessions", serverEnvironment());
    client = await connect();
    await vi.waitFor(
      async () =>
        expect((await entityData(client, "session", session.id)).worktree?.state).toBe("missing"),
      { timeout: 30_000, interval: 50 },
    );
    expect(
      await refusal(client.client.call("sessions.send", { session: session.id, text: "go" })),
    ).toEqual({
      code: errorCode.worktreeMissing,
      message: `This session's worktree is gone: ${made}. Remove it to clear Git's record of it, or start a new session`,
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
