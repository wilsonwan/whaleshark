import { setTimeout as delay } from "node:timers/promises";
import { existsSync, mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { DirectoryChanged } from "@whaleshark/protocol";
import { expect, test, vi } from "vite-plus/test";
import { searchFileName } from "./search/index-file.ts";
import { commitAll, initRepository, testGitEnvironment, write } from "./git-test-support.ts";
import {
  agentPids,
  connect,
  dataDir,
  folder,
  home,
  refusal,
  root,
  stop,
  turn,
  waitForAgentItem,
  waitUntilGone,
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
  write(folder, "a.txt", "one\n");
  commitAll(env, folder, "first");
}

async function startIn(client: ProtocolClient, project: string, hint?: string) {
  const params = hint === undefined ? {} : { worktree: { base: { kind: "current" }, hint } };
  const { session } = await client.client.call("sessions.start", {
    project,
    agent: "fake",
    ...(params as object),
  });
  return session.id;
}

function count(sql: string, ...values: string[]): number {
  const db = new DatabaseSync(join(dataDir, "server.db"), { readOnly: true });
  try {
    return Number(db.prepare(sql).get(...values)?.n);
  } finally {
    db.close();
  }
}

function changesSince(client: ProtocolClient, from: number): DirectoryChanged[] {
  return client.events
    .slice(from)
    .flatMap((event) =>
      event.name === "directory.changed" ? [event.data as DirectoryChanged] : [],
    );
}

test("deleting one archived conversation keeps the folder, branch, worktree and other sessions", async () => {
  repository();
  await startTerminalServer(serverEnvironment());
  const client = await connect();
  const other = await connect();
  const project = await addProject(await terminalClient(), folder);
  const session = await startIn(client, project, "Keep work");
  const keep = await startIn(client, project);
  const tree = await client.client.call("sessions.worktree", { session });
  const { attachment } = await client.client.upload({
    name: "sample.txt",
    bytes: Buffer.from("example"),
  });
  await client.client.call("sessions.send", {
    session,
    text: "default",
    attachments: [attachment.id],
  });
  await vi.waitFor(
    async () => {
      const { sessions } = await client.client.call("sessions.get", { sessions: [session] });
      expect(sessions[0]?.data.state).toBe("done");
    },
    { timeout: 30000 },
  );
  await client.client.call("sessions.archive", { session, archived: true });
  const files = ["proofs", "recordings"].map((name) => join(dataDir, name, session));
  for (const path of files) {
    mkdirSync(path, { recursive: true });
    write(path, "example", "test");
  }
  files.push(join(dataDir, "attachments", attachment.id));
  mkdirSync(join(dataDir, "model-defaults"), { recursive: true });
  write(join(dataDir, "model-defaults"), session + ".json", "{}");
  files.push(join(dataDir, "model-defaults", session + ".json"));
  const kept = [
    ["instead:" + session, "Another way"],
    ["turn-recovery:" + session, "{}"],
    ["compact-again:" + session, "{}"],
    ["missed-messages:" + session, "[]"],
    ["restored/" + session, "0"],
    ["merged/" + session, "0"],
    ["autoArchive/" + session, "null"],
    ["discarded-message:" + JSON.stringify([session, "message"]), session],
  ] as const;
  const written = new DatabaseSync(join(dataDir, "server.db"), { timeout: 5000 });
  for (const row of kept)
    written.prepare("INSERT OR REPLACE INTO settings (name, value) VALUES (?, ?)").run(...row);
  written.close();
  expect(files.every((path) => existsSync(path))).toBe(true);
  expect((await client.client.call("sessions.search", { query: "default" })).places).toMatchObject([
    { session },
  ]);
  const index = new DatabaseSync(join(dataDir, searchFileName), { readOnly: true });
  const from = other.events.length;
  try {
    const indexed = index.prepare("SELECT number FROM sessions WHERE id = ?");
    const number = indexed.get(session)!.number!;
    const texts = index.prepare("SELECT 1 FROM texts WHERE session = ?");
    expect(texts.get(number)).toBeDefined();
    await delay(500);
    await client.client.call("sessions.delete", { session });
    await vi.waitFor(
      () => {
        expect(indexed.get(session)).toBeUndefined();
        expect(texts.get(number)).toBeUndefined();
      },
      { timeout: 5000 },
    );
  } finally {
    index.close();
  }
  await vi.waitFor(() =>
    expect(changesSince(other, from).flatMap((event) => event.entities)).toContainEqual(
      expect.objectContaining({
        kind: "machine",
        data: expect.objectContaining({ deletedSession: session, archivedSessions: 0 }),
      }),
    ),
  );
  expect(await other.client.call("sessions.get", { sessions: [session, keep] })).toMatchObject({
    missing: [session],
    sessions: [{ id: keep }],
  });
  expect((await client.client.call("sessions.search", { query: "default" })).places).toEqual([]);
  for (const path of files) expect(existsSync(path)).toBe(false);
  expect(existsSync(join(tree.folder, "a.txt"))).toBe(true);
  expect(existsSync(join(folder, "a.txt"))).toBe(true);
  expect(
    count("SELECT count(*) AS n FROM worktrees WHERE folder=? AND session_id IS NULL", tree.folder),
  ).toBe(1);
  expect(count("SELECT count(*) AS n FROM attachments WHERE id=?", attachment.id)).toBe(0);
  for (const [name] of kept)
    expect(count("SELECT count(*) AS n FROM settings WHERE name=?", name)).toBe(0);
  expect(await refusal(client.client.call("timeline.fetch", { session }))).toMatchObject({
    code: "not_found",
  });
});

test("removing a project stops and deletes what it owns, keeps usage and work at risk, and converges", async () => {
  repository();
  const server = await startTerminalServer(serverEnvironment());
  const client = await connect();
  const terminals = await terminalClient();
  const project = await addProject(terminals, folder);
  await client.client.call("projects.setChoices", {
    project,
    commands: [{ name: "Test", line: "make test" }],
    gitText: { style: "custom", rules: "Start every title with TEA:" },
    icon: "",
    folderMark: { kind: "emoji", value: "🍵" },
  });
  await client.client.call("projects.setSecret", {
    project,
    name: "WS_TEST_KEY",
    value: "kept-secret",
  });
  await client.client.call("dictation.addTerm", { project, term: "Whaleshark", heardAs: [] });

  const finished = await startIn(client, project);
  expect(await turn(client, finished, "usage")).toBe("done");
  await client.client.call("sessions.archive", { session: finished, archived: true });
  const clean = await startIn(client, project, "Clean work");
  const dirty = await startIn(client, project, "Dirty work");
  const dirtyFolder = (await client.client.call("sessions.worktree", { session: dirty })).folder;
  const cleanFolder = (await client.client.call("sessions.worktree", { session: clean })).folder;
  write(dirtyFolder, "unsaved.txt", "work in progress\n");
  await createTerminal(terminals, { session: clean });
  await createTerminal(terminals, { project });
  const { schedule } = await client.client.call("schedules.create", {
    name: "Nightly",
    enabled: true,
    prompt: "default",
    trigger: { kind: "time", time: { kind: "every", minutes: 60 } },
    target: { kind: "new", project, agent: "fake" },
  });
  const running = await startIn(client, project);
  await client.client.call("sessions.send", { session: running, text: "slow" });
  await waitForAgentItem(client, running);
  const answer = (await client.client.call("timeline.fetch", { session: running })).items.find(
    (item) => item.kind === "agent",
  )!;
  await client.client.call("sessions.send", {
    session: running,
    delivery: "queue",
    text: "> A\n\nWhy?",
    quotes: [{ item: answer.id, seq: answer.seq, start: 0, end: 3 }],
  });
  const [queued] = (await client.client.call("sessions.queue", { session: running })).entries;
  await client.client.call("sessions.editQueued", {
    session: running,
    entry: queued!.id,
    text: queued!.text,
  });
  expect(count("SELECT count(*) AS n FROM settings WHERE name LIKE 'queue-quotes:%'")).toBe(1);
  expect(count("SELECT count(*) AS n FROM settings WHERE name LIKE 'queue-revision:%'")).toBe(1);
  const pids = agentPids(server, running);
  expect(pids.length).toBeGreaterThan(0);

  const range = { since: Date.now() - 86_400_000, until: Date.now() + 86_400_000 };
  const usageBefore = await client.client.call("usage.report", { ...range, by: "project" });

  expect(await client.client.call("projects.removal", { id: project })).toEqual({
    sessions: 4,
    running: 1,
    terminals: 2,
    automations: 1,
    variables: 1,
    worktrees: 1,
    kept: { count: 1, listed: [{ folder: dirtyFolder, branch: "whaleshark/dirty-work" }] },
  });

  const from = client.events.length;
  expect(await client.client.call("projects.remove", { id: project })).toEqual({
    kept: { count: 1, listed: [{ folder: dirtyFolder, branch: "whaleshark/dirty-work" }] },
  });

  for (const pid of pids) await waitUntilGone(pid);
  expect(existsSync(cleanFolder)).toBe(false);
  expect(readdirSync(dirtyFolder)).toContain("unsaved.txt");
  expect(readdirSync(folder).sort()).toEqual([".git", "a.txt"]);
  expect(existsSync(join(dataDir, "projects", "secrets", project))).toBe(false);
  expect((await terminals.client.call("terminals.list", {})).terminals).toEqual([]);
  expect(await refusal(client.client.call("schedules.get", { id: schedule.id }))).toMatchObject({
    code: "not_found",
  });

  for (const table of ["sessions", "worktrees", "word_list_terms"])
    expect(count(`SELECT count(*) AS n FROM ${table} WHERE project_id = ?`, project)).toBe(0);
  expect(count("SELECT count(*) AS n FROM settings WHERE name LIKE 'queue-quotes:%'")).toBe(0);
  expect(count("SELECT count(*) AS n FROM settings WHERE name LIKE 'queue-revision:%'")).toBe(0);
  for (const table of ["timeline_items", "queue_entries"])
    expect(count(`SELECT count(*) AS n FROM ${table}`)).toBe(0);
  expect(count("SELECT count(*) AS n FROM usage WHERE project_id = ?", project)).toBeGreaterThan(0);
  expect(
    count("SELECT count(*) AS n FROM settings WHERE name = ?", "folder-commands:" + project),
  ).toBe(0);
  expect(count("SELECT count(*) AS n FROM settings WHERE name = ?", "git-text:" + project)).toBe(0);
  expect(count("SELECT count(*) AS n FROM settings WHERE name = ?", "folder-mark:" + project)).toBe(
    0,
  );
  expect(count("SELECT count(*) AS n FROM projects WHERE removed_at IS NOT NULL")).toBe(1);

  const removed = changesSince(client, from)
    .flatMap((change) => change.entities)
    .filter((entity) => entity.kind === "project" || entity.kind === "schedule");
  expect(removed).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ kind: "schedule", id: schedule.id, data: { removed: true } }),
      expect.objectContaining({ kind: "project", id: project, data: { removed: true } }),
    ]),
  );

  const fresh = await connect();
  const reset = await fresh.client.call("directory.subscribe", {});
  expect(reset.entities.filter((entity) => entity.kind === "project")).toEqual([]);
  expect(reset.entities.filter((entity) => entity.kind === "session")).toEqual([]);

  const usageAfter = await client.client.call("usage.report", { ...range, by: "project" });
  expect(usageAfter.totals).toEqual(usageBefore.totals);
  expect(usageAfter.rows).toEqual([{ ...usageBefore.rows[0], removed: true }]);
  const bySession = await client.client.call("usage.report", { ...range, by: "session" });
  expect(bySession.rows).toMatchObject([{ session: finished, agent: "fake" }]);

  expect(await client.client.call("projects.remove", { id: project })).toEqual({
    kept: { count: 0, listed: [] },
  });
  expect(readdirSync(dirtyFolder)).toContain("unsaved.txt");
  expect(await refusal(client.client.call("projects.removal", { id: project }))).toMatchObject({
    code: "not_found",
  });

  const again = await addProject(terminals, folder);
  expect(again).not.toBe(project);
  expect(await client.client.call("projects.removal", { id: again })).toMatchObject({
    sessions: 0,
    variables: 0,
    automations: 0,
  });
  await stop(server);
});

test("a client that missed the removal gets a reset without the project or its sessions", async () => {
  repository();
  const server = await startTerminalServer(serverEnvironment());
  const client = await connect();
  const terminals = await terminalClient();
  const project = await addProject(terminals, folder);
  const kept = await addProject(terminals, join(root, "home"));
  const session = await startIn(client, project);
  const other = await startIn(client, kept);
  const { epoch, seq } = await client.client.call("directory.subscribe", {});
  await client.client.call("projects.remove", { id: project });
  const later = await client.client.call("directory.subscribe", { cursor: { epoch, seq } });
  expect(later.reset).toBe(true);
  const ids = later.entities.map((entity) => entity.id);
  expect(ids).not.toContain(project);
  expect(ids).not.toContain(session);
  expect(ids).toEqual(expect.arrayContaining([kept, other]));
  expect(
    await refusal(client.client.call("sessions.send", { session, text: "hello" })),
  ).toMatchObject({ code: "not_found" });
  expect(
    await refusal(client.client.call("sessions.start", { project, agent: "fake" })),
  ).toMatchObject({ code: "not_found" });
  await stop(server);
});
