import { bestEffort } from "./best-effort.ts";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { type KnownItem } from "@whaleshark/protocol";
import { afterEach, beforeAll, describe, expect, test, vi } from "vite-plus/test";
import {
  closingMessage,
  defaultChanges,
  defaultMessage,
  defaultThinking,
  largeMessageText,
  largeOutputText,
} from "./fake-scripts.ts";
import { parseProcessStat } from "./agent-records.ts";
import { latestVersion, migrations } from "./migrations.ts";
import { maxRawLogBytes } from "./raw-log.ts";
import { pagerItems, strayPidFile } from "./test-adapters.ts";
import {
  addProject,
  agentPids,
  checkOrder,
  connect,
  dataDir,
  folder,
  kinds,
  known,
  start,
  startSession,
  states,
  stop,
  timeline,
  turn,
  useSessionServers,
  waitForAgentItem,
  waitForTimeline,
  waitUntilGone,
} from "./test-session-server.ts";
import { withTimeout, type ServerProcess } from "./test-support.ts";

vi.setConfig({ testTimeout: 60_000 });

describe("on one server", () => {
  useSessionServers("all");
  let server: ServerProcess;
  let project: string;

  beforeAll(async () => {
    server = await start();
    const client = await connect();
    project = await addProject(client);
    client.close();
  });

  test("default goes working then done, and the timeline holds every item in its final version", async () => {
    const client = await connect();
    const session = await startSession(client, "fake", project);
    expect(states(client, session)).toEqual(["idle"]);

    expect(await turn(client, session, "default")).toBe("done");
    expect(states(client, session)).toEqual(["idle", "working", "done"]);
    const items = await timeline(client, session);
    checkOrder(items);
    expect(kinds(items)).toEqual([
      "user",
      "thinking",
      "agent",
      "tool:command",
      "tool:read",
      "tool:search",
      "tool:fetch",
      "tool:other",
      "tool:edit",
      "agent",
    ]);
    const [user, thinking, message, command, read, search, fetch, other, edit, closing] =
      known(items);
    expect(user).toMatchObject({ kind: "user", text: "default" });
    expect(thinking).toMatchObject({ text: defaultThinking.join(""), streaming: false });
    expect(message).toMatchObject({
      author: "Fake agent",
      model: "scripted",
      text: defaultMessage.join(""),
      streaming: false,
    });
    expect(command).toMatchObject({
      status: "done",
      tool: {
        command: "pnpm test",
        output: Array.from({ length: 10 }, (_, index) => `✓ test ${index + 1} passed\n`).join(""),
        outputTruncated: false,
        exitCode: 0,
      },
    });
    const ran = (command as KnownItem & { kind: "tool" }).duration ?? 0;
    expect(ran).toBeGreaterThanOrEqual(500);
    expect((command?.time ?? 0) + ran).toBeLessThanOrEqual(read?.time ?? 0);
    expect(read).toMatchObject({ status: "done", tool: { lines: { first: 10, last: 42 } } });
    expect(search).toMatchObject({
      status: "done",
      tool: { results: 2, output: expect.any(String) },
    });
    expect(fetch).toMatchObject({ status: "done", tool: { output: expect.any(String) } });
    expect(other).toMatchObject({
      status: "done",
      tool: { input: '{"number":36}', output: '{"state":"open"}' },
    });
    expect(edit).toMatchObject({
      status: "done",
      tool: { changes: defaultChanges, changesOmitted: 0 },
    });
    expect(closing).toMatchObject({ text: closingMessage, streaming: false });
    expect(server.stderr()).toMatch(
      new RegExp(`^Started the session ${session} in the project \\S+ with the agent fake$`, "m"),
    );

    const logs = join(dataDir, "logs");
    expect(statSync(logs).mode & 0o777).toBe(0o700);
    expect(statSync(join(logs, "agents.log")).mode & 0o777).toBe(0o600);
    const raw = readFileSync(join(logs, "agents.log"), "utf8");
    expect(raw).toMatch(new RegExp(`^\\S+ ${session} \\{"type":"item-added"`, "m"));
    expect(server.stderr()).not.toContain("Here is the plan");
  });

  test("crash: the command is cancelled, the turn failed, the server serves on, and the next send starts a new process", async () => {
    const client = await connect();
    const session = await startSession(client, "fake", project);
    expect(await turn(client, session, "crash")).toBe("error");
    const items = known(await timeline(client, session));
    expect(kinds(items)).toEqual(["user", "agent", "tool:command", "turn-end"]);
    expect(items[1]).toMatchObject({ text: "Starting the build", streaming: false });
    expect(items[2]).toMatchObject({ status: "cancelled", tool: { output: "Compiling...\n" } });
    expect((items[2] as KnownItem & { kind: "tool" }).duration).toEqual(expect.any(Number));
    expect(items[3]).toEqual(
      expect.objectContaining({
        outcome: "failed",
        error: "The agent stopped unexpectedly with exit code 1",
      }),
    );
    expect(await client.client.call("ping", {})).toEqual({});

    expect(await turn(client, session, "silent")).toBe("done");
    expect(new Set(agentPids(server, session)).size).toBe(2);
  });

  test("large: the message goes on in a second item, the output keeps its end, and the edit drops lines", async () => {
    const client = await connect();
    const session = await startSession(client, "fake", project);
    expect(await turn(client, session, "large")).toBe("done");
    const items = known(await timeline(client, session));
    checkOrder(items);
    expect(kinds(items)).toEqual(["user", "agent", "agent", "tool:command", "tool:edit"]);
    const [, first, second, command, edit] = items;
    expect(first).toMatchObject({ streaming: false });
    expect(second).toMatchObject({ streaming: false, author: "Fake agent", model: "scripted" });
    const texts = [first, second].map((item) => (item as KnownItem & { kind: "agent" }).text);
    expect(texts.join("")).toBe(largeMessageText());
    if (command?.kind !== "tool" || command.tool.kind !== "command")
      throw new Error("expected a command");
    expect(command.status).toBe("done");
    expect(command.tool.outputTruncated).toBe(true);
    expect(largeOutputText().endsWith(command.tool.output ?? "")).toBe(true);
    expect(command.tool.output?.length).toBeGreaterThan(1_000_000);
    if (edit?.kind !== "tool" || edit.tool.kind !== "edit") throw new Error("expected an edit");
    expect(edit.status).toBe("done");
    expect(edit.tool.changes.some((change) => change.linesOmitted > 0)).toBe(true);
  });

  test("an agent that cannot be started gives a failed turn end with the reason", async () => {
    const client = await connect();
    const session = await startSession(client, "missing", project);
    expect(await turn(client, session, "hello")).toBe("error");
    const items = known(await timeline(client, session));
    expect(kinds(items)).toEqual(["user", "turn-end"]);
    expect(items[1]).toMatchObject({
      outcome: "failed",
      error: expect.stringContaining("Cannot start the agent whaleshark-test-agent"),
    });
  });

  test("slow, stopped, ends as stopped within 6 seconds", async () => {
    const client = await connect();
    const session = await startSession(client, "fake", project);
    await client.client.call("sessions.send", { session, text: "slow" });
    await waitForAgentItem(client, session);
    const from = client.events.length;
    const asked = Date.now();
    expect(await client.client.call("sessions.stop", { session })).toEqual({});
    expect(Date.now() - asked).toBeLessThan(6000);
    expect(states(client, session, from)).toEqual(["stopped"]);
    const items = known(await timeline(client, session));
    expect(kinds(items)).toEqual(["user", "agent", "turn-end"]);
    expect(items[1]).toMatchObject({ streaming: false, text: expect.stringMatching(/^Working/) });
    expect(items[2]).toEqual(expect.objectContaining({ outcome: "stopped" }));
    expect(items[2]).not.toHaveProperty("error");
  });

  test("two sessions run slow at once with their own items and seq, and stopping one leaves the other", async () => {
    const client = await connect();
    const one = await startSession(client, "fake", project);
    const two = await startSession(client, "fake", project);
    await client.client.call("sessions.send", { session: one, text: "slow" });
    await client.client.call("sessions.send", { session: two, text: "slow" });
    await waitForAgentItem(client, one);
    await waitForAgentItem(client, two);
    await client.client.call("sessions.stop", { session: one });
    expect(states(client, one).at(-1)).toBe("stopped");
    expect(states(client, two).at(-1)).toBe("working");
    const first = await timeline(client, one);
    const second = await timeline(client, two);
    expect(first.map((item) => item.seq).slice(0, 2)).toEqual([1, 2]);
    expect(second.map((item) => item.seq).slice(0, 2)).toEqual([1, 2]);
    expect(new Set([...first, ...second].map((item) => item.id)).size).toBe(
      first.length + second.length,
    );
    const textOf = async () =>
      (known(await timeline(client, two))[1] as KnownItem & { kind: "agent" }).text;
    const atStop = await textOf();
    const grown = await waitForTimeline(
      two,
      async () => {
        const current = await textOf();
        return current === atStop ? undefined : current;
      },
      10000,
      () => "The other session's message stopped",
    );
    expect(grown.startsWith(atStop)).toBe(true);
    expect(states(client, two).at(-1)).toBe("working");
    await client.client.call("sessions.stop", { session: two });
    expect(states(client, two).at(-1)).toBe("stopped");
  });

  test("120 items come in pages of 50, 50 and 20, with older right on each", async () => {
    const client = await connect();
    const session = await startSession(client, "pager", project);
    expect(await turn(client, session, "go")).toBe("done");
    const newest = await client.client.call("timeline.fetch", { session });
    expect(newest.items).toHaveLength(50);
    expect(newest.older).toBe(true);
    const middle = await client.client.call("timeline.fetch", {
      session,
      before: newest.items[0]?.seq,
    });
    expect(middle.items).toHaveLength(50);
    expect(middle.older).toBe(true);
    const oldest = await client.client.call("timeline.fetch", {
      session,
      before: middle.items[0]?.seq,
    });
    expect(oldest.items).toHaveLength(20);
    expect(oldest.older).toBe(false);
    const all = [...oldest.items, ...middle.items, ...newest.items];
    expect(all).toHaveLength(pagerItems + 1);
    expect(all.map((item) => item.seq)).toEqual(
      Array.from({ length: 120 }, (_, index) => index + 1),
    );
    expect(all[0]).toMatchObject({ kind: "user", text: "go" });
  });

  test("past 16 MiB it rotates to agents.log.1", async () => {
    const client = await connect();
    const session = await startSession(client, "loud", project);
    expect(await turn(client, session, "go")).toBe("done");
    const logs = join(dataDir, "logs");
    expect(readdirSync(logs).sort()).toEqual(["agents.log", "agents.log.1"]);
    const rotated = statSync(join(logs, "agents.log.1"));
    expect(rotated.size).toBeGreaterThan(maxRawLogBytes);
    expect(rotated.size).toBeLessThan(maxRawLogBytes + 128 * 1024);
    expect(rotated.mode & 0o777).toBe(0o600);
    expect(statSync(join(logs, "agents.log")).mode & 0o777).toBe(0o600);
    expect(statSync(join(logs, "agents.log")).size).toBeLessThan(maxRawLogBytes);
  });

  async function strayGone(previous?: number): Promise<number> {
    const path = join(folder, strayPidFile);
    const pid = Number(readFileSync(path, "utf8"));
    expect(Number.isSafeInteger(pid) && pid > 0).toBe(true);
    expect(pid).not.toBe(previous);
    await waitUntilGone(pid, 3000);
    return pid;
  }

  test("what an agent started in its group ends when the agent exits, in a turn or between turns", async () => {
    const client = await connect();
    const session = await startSession(client, "stray", project);
    expect(await turn(client, session, "crash")).toBe("error");
    const first = await strayGone();
    expect(known(await timeline(client, session)).at(-1)).toEqual(
      expect.objectContaining({
        outcome: "failed",
        error: "The agent stopped unexpectedly with exit code 1",
      }),
    );
    expect(await turn(client, session, "exit")).toBe("done");
    await strayGone(first);
    expect(kinds(await timeline(client, session))).toEqual(["user", "turn-end", "user"]);
  });
});

describe("on a server of its own", () => {
  useSessionServers();

  test("SIGKILL during slow: the next start records the turn as interrupted, and a send plays a new turn", async () => {
    const server = await start();
    const client = await connect();
    const session = await startSession(client);
    await client.client.call("sessions.send", { session, text: "slow" });
    await waitForAgentItem(client, session);
    const [pid] = agentPids(server, session);
    server.child.kill("SIGKILL");
    await withTimeout(server.exited, 10_000, "the server to exit");
    await waitUntilGone(pid as number);
    const db = new DatabaseSync(join(dataDir, "server.db"), { readOnly: true });
    expect(db.prepare("SELECT state FROM sessions").get()?.state).toBe("working");
    db.close();

    const next = await start();
    expect(next.stderr()).toContain(`Recorded the turn of session ${session} as interrupted`);
    const again = await connect();
    expect(states(again, session)).toEqual([]);
    const snapshot = await again.client.call("directory.subscribe", {});
    const entity = snapshot.entities.find((each) => each.kind === "session" && each.id === session);
    expect(entity?.data).toMatchObject({ state: "stopped" });
    const items = known(await timeline(again, session));
    expect(kinds(items)).toEqual(["user", "agent", "turn-end"]);
    expect(items[1]).toMatchObject({ streaming: false });
    expect(items.at(-1)).toEqual(expect.objectContaining({ outcome: "interrupted" }));
    checkOrder(items);

    expect(await turn(again, session, "silent")).toBe("done");
    expect(kinds(await timeline(again, session))).toEqual(["user", "agent", "turn-end", "user"]);
  });

  test("a stop of the server closes every agent and exits within 5 seconds", async () => {
    const server = await start();
    const client = await connect();
    const project = await addProject(client);
    const sessions = [
      await startSession(client, "fake", project),
      await startSession(client, "fake", project),
    ];
    for (const session of sessions) {
      await client.client.call("sessions.send", { session, text: "deaf" });
      await waitForAgentItem(client, session);
    }
    const asked = Date.now();
    await stop(server);
    expect(Date.now() - asked).toBeLessThan(5000);
    for (const session of sessions)
      await waitUntilGone(agentPids(server, session)[0] as number, 100);
  });

  test("a turn that cannot be written ends the server with code 4 and the reason", async () => {
    const server = await start("full-disk");
    const client = await connect();
    const session = await startSession(client);
    await client.client.call("sessions.send", { session, text: "large" });
    const { code } = await withTimeout(server.exited, 30_000, "the server to exit");
    expect(code).toBe(4);
    expect(server.stderr()).toMatch(/^Cannot use the database .*: database or disk is full$/m);
    expect(server.stderr()).toMatch(/^Exiting with code 4$/m);
    expect(server.stderr()).not.toContain("Unexpected error");
  });

  test("a database at version 2 is backed up and migrated, its projects remain, and a session can start", async () => {
    const old = await start("two");
    await stop(old);
    const project = "4c1d2e3f-5a6b-4c7d-8e9f-0a1b2c3d4e5f";
    const oldDb = new DatabaseSync(join(dataDir, "server.db"));
    oldDb
      .prepare("INSERT INTO projects (id, name, path) VALUES (?, 'project', ?)")
      .run(project, folder);
    oldDb.close();
    const version = (path: string) => {
      const db = new DatabaseSync(path, { readOnly: true });
      try {
        return db.prepare("PRAGMA user_version").get()?.user_version;
      } finally {
        db.close();
      }
    };
    const dbPath = join(dataDir, "server.db");
    expect(version(dbPath)).toBe(2);

    const server = await start();
    expect(version(dbPath)).toBe(latestVersion(migrations));
    expect(latestVersion(migrations)).toBe(migrations.length);
    const backups = readdirSync(join(dataDir, "backups"));
    expect(backups).toEqual([expect.stringMatching(/^server-v2-\d{8}T\d{6}Z\.db$/)]);
    expect(version(join(dataDir, "backups", backups[0] ?? ""))).toBe(2);
    expect(server.stderr()).toContain("Running migration 3: add the sessions and timeline tables");
    expect(server.stderr()).toContain("Running migration 4: index the timeline by rev");
    const db = new DatabaseSync(dbPath, { readOnly: true });
    expect(
      db.prepare("SELECT sql FROM sqlite_schema WHERE name = 'timeline_items_rev'").get()?.sql,
    ).toBe("CREATE INDEX timeline_items_rev ON timeline_items (session_id, rev)");
    db.close();
    const client = await connect();
    const snapshot = await client.client.call("directory.subscribe", {});
    expect(snapshot.entities).toContainEqual(
      expect.objectContaining({
        kind: "project",
        id: project,
        data: { name: "project", path: folder, trust: "ask" },
      }),
    );
    await client.client.call("projects.setTrust", { project, trust: "trusted" });
    const session = await startSession(client, "fake", project);
    expect(await turn(client, session, "silent")).toBe("done");
    expect(existsSync(join(folder, ".whaleshark"))).toBe(false);
  });
});

describe("agent processes left by a killed server", () => {
  useSessionServers();
  const leftovers: ChildProcess[] = [];

  afterEach(() => {
    for (const child of leftovers.splice(0)) {
      const pid = child.pid;
      if (pid !== undefined) {
        bestEffort(() => {
          process.kill(-pid, "SIGKILL");
        });
      }
    }
  });

  function leftBehind(): {
    child: ChildProcess;
    pid: number;
    start: string;
    exited: Promise<void>;
  } {
    const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], {
      detached: true,
      stdio: "ignore",
    });
    leftovers.push(child);
    const pid = child.pid as number;
    const start = (parseProcessStat(readFileSync(`/proc/${pid}/stat`, "utf8")) as { start: string })
      .start;
    const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
    return { child, pid, start, exited };
  }

  function writeRecord(pid: number, start: string): string {
    const records = join(dataDir, "agents");
    mkdirSync(records, { recursive: true, mode: 0o700 });
    const file = join(records, String(pid));
    writeFileSync(file, JSON.stringify({ pid, group: pid, start }), { mode: 0o600 });
    return file;
  }

  test("a process with the recorded start time is ended at start, and its record removed", async () => {
    const left = leftBehind();
    const file = writeRecord(left.pid, left.start);
    const server = await start();
    await withTimeout(left.exited, 10_000, "the left process to end");
    expect(server.stderr()).toContain(
      `Ended the agent process group ${left.pid} that an earlier server left running`,
    );
    expect(existsSync(file)).toBe(false);
  });
});

describe("the production entry", () => {
  test("the production entry imports the Claude Code, Codex and ACP adapters, and neither the fake agent, the test adapters nor a stand-in", () => {
    const seen = new Set<string>();
    const visit = (file: string) => {
      if (seen.has(file)) return;
      seen.add(file);
      const source = readFileSync(join(import.meta.dirname, file), "utf8");
      for (const match of source.matchAll(
        /^import [^;]*? from "(\.\.?\/[^"]+)";$|\bimport\("(\.\.?\/[^"]+)"\)/gms,
      ))
        visit(join(dirname(file), (match[1] ?? match[2]) as string));
    };
    visit("main.ts");
    expect(seen.has("cli.ts")).toBe(true);
    expect(seen.has("sessions.ts")).toBe(true);
    expect(seen.has("claude-code.ts")).toBe(true);
    expect(seen.has("codex.ts")).toBe(true);
    expect(seen.has("opencode.ts")).toBe(true);
    expect(seen.has("acp.ts")).toBe(true);
    expect(seen.has("antigravity.ts")).toBe(true);
    expect(seen.has("copilot.ts")).toBe(true);
    expect(seen.has("grok.ts")).toBe(true);
    for (const file of [
      "fake-agent.ts",
      "fake-scripts.ts",
      "test-adapters.ts",
      "test-setups.ts",
      "claude-code-stand-in.ts",
      "claude-code-stand-in-scripts.ts",
      "codex-stand-in.ts",
      "codex-stand-in-scripts.ts",
      "opencode-stand-in.ts",
      "opencode-stand-in-scripts.ts",
      "acp-stand-in.ts",
      "acp-stand-in-scripts.ts",
      "test-acp-hooks.ts",
    ]) {
      expect(existsSync(join(import.meta.dirname, file)), file).toBe(true);
      expect(seen.has(file), file).toBe(false);
    }
  });
});
