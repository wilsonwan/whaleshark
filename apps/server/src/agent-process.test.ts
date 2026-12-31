import type { ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough, Writable } from "node:stream";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import {
  checkFolder,
  AgentProcess,
  spawnAgentProcess,
  startAgentProcess,
  type AgentProcessOptions,
  type ProcessExit,
} from "./agent-process.ts";
import { agentVariable, signalPrograms } from "./agent-programs.ts";
import { TestJobs } from "./test-jobs.ts";
import { Programs } from "./program.ts";
import { readProcess } from "./process-stat.ts";
import type { AgentProcessRecorder } from "./agent-records.ts";
import { handoverOpening } from "./handover.ts";
import { MemoryProcesses, TestClock } from "./test-sessions.ts";

let folder: string;

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "ws-process-"));
});

afterEach(() => {
  rmSync(folder, { recursive: true, force: true });
});

test("the process starts with the environment it is given and its own mark, and nothing of the server's", async () => {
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
    processes: new MemoryProcesses(),
    onOutput: (text) => (output += text),
    onExit: () => ended(),
  });
  await done;
  expect(JSON.parse(output)).toEqual({
    ONLY_THIS: "yes",
    [agentVariable]: expect.stringMatching(/^[\da-f-]{36}$/),
  });
});

function recording(args: string[], processes: AgentProcessRecorder = new MemoryProcesses()) {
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
    processes,
    onOutput: (text) => (record.output += text),
    onExit: (exit) => {
      record.exits.push(exit);
      ended();
    },
  };
  return { options, record, done };
}

test.each([
  {
    system: "Windows batch",
    windows: true,
    launcher: undefined,
    command: "C:\\Windows\\System32\\cmd.exe",
    args: ["/d", "/s", "/c", '""D:\\Tools\\agent.CMD" "two words""'],
    flags: { detached: false, windowsHide: true, windowsVerbatimArguments: true },
    extra: { NoDefaultCurrentDirectoryInExePath: "1" },
  },
  {
    system: "Windows Node launcher",
    windows: true,
    launcher: '@node --no-warnings "%~dp0main.js" %*',
    command: "D:\\Tools\\node.EXE",
    args: ["--no-warnings", "D:\\Tools\\main.js", "two words"],
    flags: { detached: false, windowsHide: true },
    extra: {},
  },
  {
    system: "Linux",
    windows: false,
    launcher: undefined,
    command: "agent",
    args: ["two words"],
    flags: { detached: true },
    extra: {},
  },
])("passes the $system program and options to spawn", async (example) => {
  const jobs = new TestJobs();
  const child = new EventEmitter() as unknown as ChildProcess;
  const spawn = vi.fn(() => child);
  jobs.launch = vi.fn(() => {
    throw new Error("test process");
  });
  const system = new Programs(
    example.windows,
    {
      isFile: (name) => ["D:\\Tools\\agent.CMD", "D:\\Tools\\node.EXE"].includes(name),
      checkExecute: vi.fn(),
      readLauncher: () => example.launcher,
    },
    { jobs, spawn },
  );
  const { options } = recording(["two words"]);
  const env = { Path: "D:\\Tools", SystemRoot: "C:\\Windows" };
  const agent = spawnAgentProcess({ ...options, command: "agent", env }, system);
  if (!example.windows) {
    child.emit("error", new Error("test process"));
    child.emit("close", null, null);
  }
  await expect(agent.started).rejects.toThrow("test process");
  expect(example.windows ? jobs.launch : spawn).toHaveBeenCalledExactlyOnceWith(
    example.command,
    example.args,
    {
      cwd: folder,
      env: {
        ...env,
        ...(!example.windows && { [agentVariable]: expect.any(String) }),
        ...example.extra,
      },
      shell: false,
      stdio: ["pipe", "pipe", "pipe"],
      ...example.flags,
    },
  );
});

test("a failed process echoing a multiline prompt leaves no record in stderr logs or diagnostics", async () => {
  const { options, record, done } = recording([
    "-e",
    "process.exitCode = 1; process.stdin.pipe(process.stderr)",
  ]);
  const diagnostics: string[] = [];
  const agent = await startAgentProcess({ ...options, onStderr: (line) => diagnostics.push(line) });
  agent.stdin.end(
    "starting\nerror: " +
      handoverOpening +
      ' Quoted data.\n\n<record>\n["Message","user","history marker",""]\n["Agent","name","reply marker"]\n</record>\n\nprompt marker\n',
  );
  await done;
  expect(record.exits).toEqual([{ code: 1, signal: null }]);
  expect(record.raw).toEqual(["stderr: starting"]);
  expect(diagnostics).toEqual(["starting"]);
});

test("a process that cannot be started rejects `started`, reports no exit, and closes at once", async () => {
  const { options, record } = recording([]);
  const agent = spawnAgentProcess({ ...options, command: join(folder, "does-not-exist") });
  await expect(agent.started).rejects.toThrow(/^Cannot start the agent does-not-exist: /);
  expect(agent.pid).toBeUndefined();
  await agent.close();
  expect(record.exits).toEqual([]);
});

test("a started process has a record while it runs, and none once its exit is reported", async () => {
  const processes = new MemoryProcesses();
  const add = vi.spyOn(processes, "add");
  const remove = vi.spyOn(processes, "remove");
  const seen: boolean[] = [];
  const { options, done } = recording(
    ["-e", "process.stdin.on('end', () => {}); process.stdin.resume()"],
    processes,
  );
  const agent = spawnAgentProcess({
    ...options,
    onExit: (exit) => {
      seen.push(processes.pids.has(agent.pid as number));
      options.onExit(exit);
    },
  });
  await agent.started;
  expect(processes.pids).toEqual(new Set([agent.pid]));
  agent.stdin.end();
  await done;
  expect(add).toHaveBeenCalledExactlyOnceWith(agent.pid, expect.any(String));
  expect(remove).toHaveBeenCalledExactlyOnceWith(agent.pid);
  expect(seen).toEqual([false]);
  expect(processes.pids.size).toBe(0);
});

test("a Unix listing can keep its tree for shutdown", async () => {
  const processes = { needsTree: true, add: vi.fn(), remove: vi.fn() };
  const { options, done } = recording([], processes);
  const agent = await startAgentProcess({ ...options, command: "/bin/true" });
  await done;
  expect(processes.add).toHaveBeenCalledExactlyOnceWith(
    agent.pid,
    expect.any(String),
    expect.objectContaining({ windows: false, child: expect.objectContaining({ pid: agent.pid }) }),
  );
});

test("a recorder that throws makes `started` reject, ends the process and reports no exit", async () => {
  const added: number[] = [];
  const processes: AgentProcessRecorder = {
    add: (pid) => {
      added.push(pid);
      throw new Error("no space left");
    },
    remove: () => {
      throw new Error("must not be called");
    },
  };
  const { options, record } = recording(["-e", "setTimeout(() => {}, 60000)"], processes);
  const agent = spawnAgentProcess(options);
  await expect(agent.started).rejects.toThrow(
    /^Cannot start the agent node: its process cannot be recorded: no space left$/,
  );
  try {
    await vi.waitFor(() => expect(() => process.kill(agent.pid as number, 0)).toThrow(/ESRCH/));
  } finally {
    await agent.close();
  }
  expect(added).toEqual([agent.pid]);
  expect(record.exits).toEqual([]);
});

test("agent input distinguishes written, skipped and failed writes", async () => {
  const { options } = recording([]);
  const make = (stdin: Writable) =>
    new AgentProcess(
      Object.assign(new EventEmitter(), { stdin }) as unknown as ChildProcess,
      options,
    );
  const input = new PassThrough();
  const agent = make(input);
  const write = (target: AgentProcess) => new Promise((resolve) => target.write("prompt", resolve));
  const written = await write(agent);
  input.end();
  const skipped = await write(agent);
  const failed = await write(
    make(
      new Writable({
        write(_chunk, _encoding, done) {
          done(new Error("write failed"));
        },
      }),
    ),
  );
  expect([written, skipped, failed]).toEqual(["written", "skipped", "failed"]);
  expect(input.read().toString()).toBe("prompt");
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

/** An agent that starts a command in a session of its own, tells its pid and then does `then`. */
const starting = (then: string, first = "") => [
  "-e",
  `${first}
  const { spawn } = require("node:child_process");
  const command = spawn("sleep", ["60"], { detached: true, stdio: "ignore" });
  process.stdout.write(String(command.pid), () => { ${then} });`,
];

test.each([
  ["fails", "process.exit(1)"],
  ["is killed", "process.kill(process.pid, 'SIGKILL')"],
])("no command goes on after an agent that %s", async (_how, then) => {
  const { options, record, done } = recording(starting(then));
  await startAgentProcess(options);
  await done;
  await expect.poll(() => readProcess(Number(record.output))).toBeUndefined();
});

test("an agent that does not end when asked takes its commands with it", async () => {
  const { options, record } = recording(
    starting("setInterval(() => {}, 1000)", "process.on('SIGTERM', () => {});"),
  );
  const agent = await startAgentProcess(options);
  await expect.poll(() => record.output).not.toBe("");
  await agent.close();
  await expect.poll(() => readProcess(Number(record.output))).toBeUndefined();
});

test("an agent that dies from the signal to end takes its commands with it", async () => {
  const { options, record } = recording(starting("setInterval(() => {}, 1000)"));
  const agent = await startAgentProcess(options);
  await expect.poll(() => record.output).not.toBe("");
  await agent.close();
  expect(record.exits).toEqual([{ code: null, signal: "SIGTERM" }]);
  await expect.poll(() => readProcess(Number(record.output))).toBeUndefined();
});

test("a command that an agent left on purpose stays when the agent ends as it should", async () => {
  const { options, record, done } = recording(starting("process.exit(0)"));
  const agent = await startAgentProcess(options);
  await done;
  await agent.close();
  const pid = Number(record.output);
  const found = readProcess(pid);
  expect(found).toBeDefined();
  signalPrograms([{ pid, group: pid, start: "another process" }], "SIGKILL");
  expect(readProcess(pid)).toEqual(found);
  process.kill(pid, "SIGKILL");
});

test("Windows drains output, stops remaining commands and removes the record before the only exit", async () => {
  const jobs = new TestJobs();
  const clock = new TestClock();
  const system = jobs.system(clock);
  const processes = new MemoryProcesses();
  const { options, record, done } = recording([], processes);
  const agent = await startAgentProcess(
    {
      ...options,
      command: "C:\\agent.exe",
      env: { ONLY: "yes" },
      clock,
      extraPipe: true,
      onExit(exit) {
        expect(processes.pids.size).toBe(0);
        expect(record.output).toBe("last bytes");
        options.onExit(exit);
      },
    },
    system,
  );
  expect(agent.pid).toBe(100);
  const start = jobs.starts[0]!;
  expect(start.options.env).toEqual({ ONLY: "yes" });
  expect(agent.extraPipe).toBe(start.pipes[3]);
  expect(agent.stdin).toBe(start.pipes[0]);
  expect(processes.pids.has(100)).toBe(true);
  jobs.join(100, 101);
  agent.pauseOutput();
  start.pipes[1]!.end("last bytes");
  expect(record.output).toBe("");
  jobs.exit(100, 7);
  clock.advance(20);
  start.pipes[2]!.end("diagnostic");
  await new Promise((resolve) => setImmediate(resolve));
  expect(record.exits).toEqual([]);
  expect(processes.pids.has(100)).toBe(true);
  clock.advance(2000);
  await done;
  await agent.close();
  expect(jobs.killed).toEqual([2n]);
  expect(record.exits).toEqual([{ code: 7, signal: null }]);
  expect(record.raw).toEqual(["stderr: diagnostic"]);
  expect(agent.extraPipe?.destroyed).toBe(true);
  expect(clock.pending).toBe(0);
});

test.each(["record", "resume", "containment"])(
  "a Windows %s failure rejects started with no exit or surviving program",
  async (failure) => {
    const jobs = new TestJobs();
    const clock = new TestClock();
    const processes = {
      add: vi.fn(() => {
        throw new Error("record failed");
      }),
      remove: vi.fn(),
    };
    if (failure === "resume")
      jobs.resume = () => {
        throw new Error("resume failed");
      };
    if (failure === "containment")
      jobs.suspend = () => {
        throw new Error("containment failed");
      };
    jobs.onResume = (pid) => jobs.join(pid, pid + 1);
    const { options, record } = recording([], processes);
    const agent = spawnAgentProcess(
      { ...options, clock, command: "C:\\agent.exe", extraPipe: true },
      jobs.system(clock),
    );
    await expect(agent.started).rejects.toThrow(failure + " failed");
    expect(jobs.jobs.get(1n)?.size).toBe(0);
    clock.advance(2000);
    await agent.close();
    expect(processes.remove).not.toHaveBeenCalled();
    expect(record.exits).toEqual([]);
    expect(clock.pending).toBe(0);
  },
);

test("a Unix agent's command shares the detached group and stops with it", async () => {
  const { options, record } = recording(["-c", 'sleep 60 & echo "$!"; wait']);
  const agent = await startAgentProcess({ ...options, command: "/bin/sh" });
  try {
    await expect.poll(() => record.output).toMatch(/^\d+\n$/);
    expect(readProcess(Number(record.output))?.group).toBe(agent.pid);
  } finally {
    await agent.close();
  }
  expect(record.exits).toEqual([{ code: null, signal: "SIGTERM" }]);
  await expect.poll(() => readProcess(Number(record.output))).toBeUndefined();
});
