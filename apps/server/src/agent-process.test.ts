import type { ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, expect, test } from "vite-plus/test";
import {
  checkFolder,
  AgentProcess,
  spawnAgentProcess,
  startAgentProcess,
  type AgentProcessOptions,
  type ProcessExit,
} from "./agent-process.ts";

let folder: string;

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "ws-process-"));
});

afterEach(() => {
  rmSync(folder, { recursive: true, force: true });
});

test("the process starts with the environment it is given, and nothing of the server's", async () => {
  let output = "";
  let ended = () => {};
  const done = new Promise<void>((resolve) => (ended = resolve));
  await startAgentProcess({
    command: process.execPath,
    args: ["-e", "process.stdout.write(JSON.stringify(process.env))"],
    env: { ONLY_THIS: "yes" },
    folder,
    sessionId: "s",
    log: () => {},
    rawLog: () => {},
    onOutput: (text) => (output += text),
    onExit: () => ended(),
  });
  await done;
  expect(JSON.parse(output)).toEqual({ ONLY_THIS: "yes" });
});

function recording(args: string[]) {
  const record = { output: "", exits: [] as ProcessExit[], raw: [] as string[] };
  let ended = () => {};
  const done = new Promise<void>((resolve) => (ended = resolve));
  const options: AgentProcessOptions = {
    command: process.execPath,
    args,
    env: {},
    folder,
    sessionId: "s",
    log: () => {},
    rawLog: (text) => record.raw.push(text),
    onOutput: (text) => (record.output += text),
    onExit: (exit) => {
      record.exits.push(exit);
      ended();
    },
  };
  return { options, record, done };
}

test("spawnAgentProcess gives the process at once, and its input reaches it", async () => {
  const { options, record, done } = recording([
    "-e",
    "process.stdin.on('data', (text) => process.stdout.write(String(text).toUpperCase()))",
  ]);
  const agent = spawnAgentProcess(options);
  expect(agent.pid).toEqual(expect.any(Number));
  await agent.started;
  agent.stdin.write("hello");
  agent.stdin.end();
  await done;
  expect(record.output).toBe("HELLO");
  expect(record.exits).toEqual([{ code: 0, signal: null }]);
});

test("a process that cannot be started rejects `started`, reports no exit, and closes at once", async () => {
  const { options, record } = recording([]);
  const agent = spawnAgentProcess({ ...options, command: join(folder, "does-not-exist") });
  await expect(agent.started).rejects.toThrow(/^Cannot start the agent does-not-exist: /);
  expect(agent.pid).toBeUndefined();
  await agent.close();
  expect(record.exits).toEqual([]);
});

test("output held back is not read until it is let go", async () => {
  const stdout = new PassThrough();
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout,
    stderr: new PassThrough(),
    pid: undefined,
  });
  const { options, record } = recording([]);
  const agent = new AgentProcess(child as unknown as ChildProcess, options);
  const turn = () => new Promise((resolve) => setImmediate(resolve));
  agent.pauseOutput();
  stdout.write("held back");
  await turn();
  expect(record.output).toBe("");
  agent.resumeOutput();
  await turn();
  expect(record.output).toBe("held back");
});

test("checkFolder accepts a folder, and refuses a missing path and a file with a reason", () => {
  expect(() => checkFolder(folder)).not.toThrow();
  expect(() => checkFolder(join(folder, "missing"))).toThrow(
    /^Cannot start the agent in .*missing: /,
  );
  writeFileSync(join(folder, "file"), "");
  expect(() => checkFolder(join(folder, "file"))).toThrow(
    /^Cannot start the agent in .*file: it is not a folder$/,
  );
});
