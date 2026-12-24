import { TerminalClient } from "../apps/server/src/terminals/test-terminal-client.ts";
import { attach } from "../apps/server/src/terminals/test-terminal-server.ts";
import { terminalProcesses } from "./smoke-terminals.ts";
import { EventEmitter } from "node:events";
import { mkdtempSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, test, vi, type TestContext } from "vite-plus/test";
import {
  isolatedEnvironment,
  removeIsolatedEnvironment,
  withTimeout,
} from "../apps/server/src/test-support.ts";
import {
  addSmokeProject,
  runSmoke,
  smokeProjectName,
  smokeSessionName,
  type SignalSource,
} from "./smoke-server.ts";

let records: string;
beforeAll(() => {
  records = mkdtempSync(join(tmpdir(), "ws-records-"));
  vi.stubEnv("WHALESHARK_FAILED_RECORDS", records);
});
afterAll(() => {
  vi.unstubAllEnvs();
  rmSync(records, { recursive: true, force: true });
  removeIsolatedEnvironment();
});

function smokeRun({ onTestFinished }: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "ws-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const signals: EventEmitter & SignalSource = new EventEmitter();
  const reports: string[] = [];
  return {
    root,
    signals,
    reports,
    options: {
      env: isolatedEnvironment(),
      report: (text: string) => reports.push(text),
      signals,
      root,
    },
  };
}

async function startTerminal(
  connection: TerminalClient,
  dataDir: string,
  userData: string,
  root: string,
) {
  const { client } = connection;
  const { entities } = await client.call("directory.subscribe", {});
  const project = entities.find((e) => e.kind === "project")!.id;
  const { session } = await client.call("sessions.start", { project, agent: "fake" });
  const { terminal } = await client.call("terminals.create", {
    target: { session: session.id },
    cols: 80,
    rows: 24,
  });
  const shell = join(userData, "bin", "test-shell");
  const { running } = terminalProcesses(dataDir, shell);
  await attach(connection, terminal.id, 1);
  expect(running()).toHaveLength(2);
  expect(terminalProcesses(root, shell + "-other").running()).toEqual([]);
  return running;
}

describe.concurrent("a smoke run", () => {
  test("runs the check against a listening server with a project that asks first, then stops it, its terminals and removes the folders", async (context) => {
    const { root, signals, reports, options } = smokeRun(context);
    let running: (() => number[]) | undefined;
    const code = await runSmoke(async ({ dataDir, userData, home, project, session }) => {
      expect(readdirSync(root).sort()).toEqual(
        [dataDir, userData, home].map((folder) => folder.slice(root.length + 1)).sort(),
      );
      expect(project).toBe(join(home, smokeProjectName));
      expect(session).toBe(join(home, smokeSessionName));
      expect(readdirSync(home).sort()).toEqual([smokeProjectName, smokeSessionName]);
      expect(readdirSync(session).sort()).toEqual([".git", "AGENTS.md", "notes.txt"]);
      expect(statSync(join(session, "notes.txt")).isFile()).toBe(true);
      expect(statSync(project).isDirectory()).toBe(true);
      expect(readdirSync(project)).toEqual([]);
      expect(project.startsWith(`${dataDir}/`)).toBe(false);
      const connection = await TerminalClient.connect(join(dataDir, "server.sock"));
      const { client } = connection;
      try {
        const listed = await client.call("folders.list", {});
        expect(listed).toMatchObject({
          path: realpathSync(home),
          home: realpathSync(home),
          entries: [{ name: smokeProjectName }, { name: smokeSessionName }],
        });
        expect(isolatedEnvironment().HOME).not.toBe(home);
        const { entities } = await client.call("directory.subscribe", {});
        const projects = entities.filter((entity) => entity.kind === "project");
        expect(projects).toHaveLength(1);
        const bases = await client.call("worktrees.bases", { project: projects[0]!.id });
        expect(bases.current).toEqual({
          branch: "main",
          commit: expect.stringMatching(/^[a-f0-9]+$/),
        });
        expect(bases.default).toEqual({ kind: "current" });
        expect(projects[0]).toMatchObject({ data: { name: smokeSessionName, trust: "ask" } });
        expect(entities.filter((entity) => entity.kind === "session")).toEqual([]);
        running = await startTerminal(connection, dataDir, userData, root);
      } finally {
        connection.close();
      }
      return 0;
    }, options);
    expect(reports).toEqual([]);
    expect(code).toBe(0);
    expect(running?.()).toEqual([]);
    expect(readdirSync(root)).toEqual([]);
    expect(signals.listenerCount("SIGINT") + signals.listenerCount("SIGTERM")).toBe(0);
  }, 30_000);

  test("passes on the check's failure with the server's record, and still stops the server and removes the folders", async (context) => {
    const { root, reports, options } = smokeRun(context);
    const code = await runSmoke(async ({ dataDir }) => {
      await expect(addSmokeProject(dataDir, "/nowhere/at-all")).rejects.toThrow();
      return 3;
    }, options);
    expect(code).toBe(3);
    const told = reports.join("");
    expect(told).toMatch(
      /^The server's record of it:\n {2}Failed:\n {4}once {2}call projects.add /,
    );
    const kept = /--data-dir (\S+)/.exec(told)![1]!;
    expect(resolve(kept).startsWith(`${records}/smoke-`)).toBe(true);
    expect(readdirSync(join(kept, "record"))).toContain("traces.jsonl");
    expect(readdirSync(root)).toEqual([]);
  }, 30_000);

  test("a check that throws still stops the server and its terminals", async (context) => {
    const { root, options } = smokeRun(context);
    let running: (() => number[]) | undefined;
    const run = runSmoke(async ({ dataDir, userData }) => {
      const connection = await TerminalClient.connect(join(dataDir, "server.sock"));
      try {
        running = await startTerminal(connection, dataDir, userData, root);
        throw Error("Stopped by the check");
      } finally {
        connection.close();
      }
    }, options);
    await expect(run).rejects.toThrow("Stopped by the check");
    expect(running?.()).toEqual([]);
    expect(readdirSync(root)).toEqual([]);
  }, 30_000);

  test("fails and prints the log when the server does not exit with code 0", async (context) => {
    const { root, reports, options } = smokeRun(context);
    const code = await runSmoke(async ({ dataDir }, exited) => {
      rmSync(join(dataDir, "server.sock"));
      writeFileSync(join(dataDir, "server.sock"), "");
      await exited;
      return 0;
    }, options);
    expect(code).toBe(1);
    expect(reports.join("")).toMatch(/The server exited with code 1/);
    expect(reports.join("")).toMatch(/Listening on /);
    expect(readdirSync(root)).toEqual([]);
  }, 30_000);

  test("a stop signal before the server starts removes the folders, and runs no check", async (context) => {
    const { root, signals, reports, options } = smokeRun(context);
    let checked = false;
    const run = runSmoke(async () => {
      checked = true;
      return 0;
    }, options);
    signals.emit("SIGINT", "SIGINT");
    expect(await run).toBe(130);
    expect(reports).toEqual(["The check was stopped by SIGINT\n"]);
    expect(checked).toBe(false);
    expect(readdirSync(root)).toEqual([]);
  }, 30_000);

  test("a stop signal during the check stops the server and its terminals and removes the folders", async (context) => {
    const { root, signals, options } = smokeRun(context);
    let running: (() => number[]) | undefined;
    const code = await runSmoke(async ({ dataDir, userData }) => {
      const connection = await TerminalClient.connect(join(dataDir, "server.sock"));
      const { client } = connection;
      try {
        running = await startTerminal(connection, dataDir, userData, root);
        signals.emit("SIGTERM", "SIGTERM");
        const end = await withTimeout(client.ended, 10_000, "the server to stop");
        expect(end).toMatchObject({ kind: "bye", bye: { reason: "stopping" } });
      } finally {
        connection.close();
      }
      return 0;
    }, options);
    expect(code).toBe(143);
    expect(running?.()).toEqual([]);
    expect(readdirSync(root)).toEqual([]);
  }, 30_000);
});
