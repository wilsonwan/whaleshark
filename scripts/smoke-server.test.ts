import { terminalProcesses } from "./smoke-terminals.ts";
import { EventEmitter } from "node:events";
import { mkdtempSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeEach, expect, test } from "vite-plus/test";
import {
  connectProtocolClient,
  isolatedEnvironment,
  removeIsolatedEnvironment,
  withTimeout,
} from "../apps/server/src/test-support.ts";
import { runSmoke, smokeProjectName, smokeSessionName, type SignalSource } from "./smoke-server.ts";

let root: string;
let signals: EventEmitter & SignalSource;
let reports: string[];
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "ws-"));
  signals = new EventEmitter();
  reports = [];
});
afterEach(() => rmSync(root, { recursive: true, force: true }));
afterAll(removeIsolatedEnvironment);

const options = () => ({
  env: isolatedEnvironment(),
  report: (text: string) => reports.push(text),
  signals,
  root,
});

test("runs the check against a listening server, stops it and removes the folders", async () => {
  const code = await runSmoke(async ({ dataDir, userData, home, project, session }) => {
    expect(readdirSync(root).sort()).toEqual(
      [dataDir, userData, home].map((folder) => folder.slice(root.length + 1)).sort(),
    );
    expect(project).toBe(join(home, smokeProjectName));
    expect(session).toBe(join(home, smokeSessionName));
    expect(readdirSync(home).sort()).toEqual([smokeProjectName, smokeSessionName]);
    expect(readdirSync(session).sort()).toEqual([".git", "notes.txt"]);
    expect(statSync(join(session, "notes.txt")).isFile()).toBe(true);
    expect(statSync(project).isDirectory()).toBe(true);
    expect(readdirSync(project)).toEqual([]);
    expect(project.startsWith(`${dataDir}/`)).toBe(false);
    const client = await connectProtocolClient(join(dataDir, "server.sock"));
    // The server's home is the temporary one, not the home of the environment it was given.
    const listed = await client.client.call("folders.list", {});
    expect(listed).toMatchObject({
      path: realpathSync(home),
      home: realpathSync(home),
      entries: [{ name: smokeProjectName }, { name: smokeSessionName }],
    });
    expect(isolatedEnvironment().HOME).not.toBe(home);
    client.close();
    return 0;
  }, options());
  expect(code).toBe(0);
  expect(reports).toEqual([]);
  expect(readdirSync(root)).toEqual([]);
  expect(signals.listenerCount("SIGINT") + signals.listenerCount("SIGTERM")).toBe(0);
}, 30_000);

test("adds the smoke-session folder as a project that asks first, and starts no session", async () => {
  const code = await runSmoke(async ({ dataDir, session }) => {
    const client = await connectProtocolClient(join(dataDir, "server.sock"));
    const { entities } = await client.client.call("directory.subscribe", {});
    const projects = entities.filter((entity) => entity.kind === "project");
    expect(projects).toHaveLength(1);
    const bases = await client.client.call("worktrees.bases", { project: projects[0]!.id });
    expect(bases.current).toEqual({ branch: "main", commit: expect.stringMatching(/^[a-f0-9]+$/) });
    expect(bases.default).toEqual({ kind: "current" });
    expect(projects[0]).toMatchObject({ data: { name: smokeSessionName, trust: "ask" } });
    expect(entities.filter((entity) => entity.kind === "session")).toEqual([]);
    expect(session.endsWith(`/${smokeSessionName}`)).toBe(true);
    client.close();
    return 0;
  }, options());
  expect(code).toBe(0);
  expect(reports).toEqual([]);
}, 30_000);

test("passes on the check's failure, and still stops the server and removes the folders", async () => {
  const code = await runSmoke(async () => 3, options());
  expect(code).toBe(3);
  expect(readdirSync(root)).toEqual([]);
}, 30_000);

test("fails and prints the log when the server does not exit with code 0", async () => {
  const code = await runSmoke(async ({ dataDir }) => {
    // The socket file is replaced, which makes the server exit with code 1.
    rmSync(join(dataDir, "server.sock"));
    writeFileSync(join(dataDir, "server.sock"), "");
    await new Promise((resolve) => setTimeout(resolve, 3000));
    return 0;
  }, options());
  expect(code).toBe(1);
  expect(reports.join("")).toMatch(/The server exited with code 1/);
  expect(reports.join("")).toMatch(/Listening on /);
  expect(readdirSync(root)).toEqual([]);
}, 30_000);

test("a stop signal before the server starts removes the folders, and runs no check", async () => {
  let checked = false;
  const run = runSmoke(async () => {
    checked = true;
    return 0;
  }, options());
  signals.emit("SIGINT", "SIGINT");
  expect(await run).toBe(130);
  expect(checked).toBe(false);
  expect(readdirSync(root)).toEqual([]);
}, 30_000);

test("a stop signal during the check stops the server and removes the folders", async () => {
  const code = await runSmoke(async ({ dataDir }) => {
    const client = await connectProtocolClient(join(dataDir, "server.sock"));
    signals.emit("SIGTERM", "SIGTERM");
    // The server stops: it says so, and the connection ends.
    const end = await withTimeout(client.client.ended, 10_000, "the server to stop");
    expect(end).toMatchObject({ kind: "bye", bye: { reason: "stopping" } });
    return 0;
  }, options());
  expect(code).toBe(143);
  expect(readdirSync(root)).toEqual([]);
}, 30_000);

test.each(["success", "failure", "interruption"])(
  "only this run's detached host and shell stop on %s",
  async (ending) => {
    let running: (() => number[]) | undefined;
    const run = runSmoke(async ({ dataDir, userData }) => {
      const client = await connectProtocolClient(join(dataDir, "server.sock"));
      try {
        const { entities } = await client.client.call("directory.subscribe", {});
        const project = entities.find((e) => e.kind === "project")!.id;
        const { session } = await client.client.call("sessions.start", { project, agent: "fake" });
        await client.client.call("terminals.create", {
          target: { session: session.id },
          cols: 80,
          rows: 24,
        });
        const shell = join(userData, "bin", "test-shell");
        running = terminalProcesses(dataDir, shell).running;
        expect(running()).toHaveLength(2);
        expect(terminalProcesses(root, shell + "-other").running()).toEqual([]);
        if (ending === "failure") throw Error("Stopped by the check");
        if (ending === "interruption") signals.emit("SIGINT", "SIGINT");
        return 0;
      } finally {
        client.close();
      }
    }, options());
    if (ending === "failure") await expect(run).rejects.toThrow("Stopped by the check");
    else expect(await run).toBe(ending === "success" ? 0 : 130);
    expect(running?.()).toEqual([]);
    expect(readdirSync(root)).toEqual([]);
  },
  30000,
);
