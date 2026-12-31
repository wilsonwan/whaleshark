import { ChildProcess } from "node:child_process";
import { PassThrough } from "node:stream";
import { expect, test, vi } from "vite-plus/test";
import { macGroupPrograms } from "./agent-programs.ts";
import { Programs } from "./program.ts";
import { killGraceMs, startTree } from "./program-tree.ts";
import { TestJobs } from "./test-jobs.ts";
import { TestClock } from "./test-sessions.ts";
import { windowsBindings, windowsInput } from "./windows-jobs.ts";

function setup() {
  const jobs = new TestJobs();
  const clock = new TestClock();
  const system = jobs.system(clock);
  const log = vi.fn();
  const start = () => startTree(system, system.start("C:\\app.exe", []), {}, { log });
  return { jobs, clock, start, log };
}

test("the leader and its first grandchild are contained before any user code runs", async () => {
  const { jobs, clock, start } = setup();
  jobs.onResume = (pid) => {
    const { jobs: handles } = jobs.starts.find((item) => item.pid === pid)!;
    for (const job of handles) {
      expect(jobs.limited.has(job)).toBe(true);
      expect(jobs.jobs.get(job)!.has(pid)).toBe(true);
    }
    jobs.join(pid, pid + 100);
  };
  const first = start();
  const second = start();
  expect(jobs.resumed).toEqual([]);
  await Promise.resolve();
  expect(jobs.resumed).toEqual([100, 101]);
  expect(jobs.starts.map(({ jobs }) => jobs)).toEqual([
    [1n, 2n],
    [1n, 3n],
  ]);
  jobs.exit(100);
  clock.advance(20);
  expect(first.members()).toEqual([{ pid: 200, group: 100, start: "18446744073709551615" }]);
  first.force();
  expect(jobs.killed).toEqual([2n]);
  expect(second.members().map((p) => p.pid)).toEqual([101, 201]);
  jobs.close(1n);
  expect(second.alive()).toBe(false);
  await second.stop();
  clock.advance(killGraceMs);
  expect(clock.pending).toBe(0);
  expect(jobs.jobs.size).toBe(0);
});

test("a growing list, an exit in mid-query and a reused PID keep exact identities", async () => {
  const { jobs, clock, start } = setup();
  const tree = start();
  await Promise.resolve();
  for (let pid = 201; pid <= 220; pid++) jobs.join(100, pid);
  const before = tree.members();
  expect(jobs.queries).toEqual([16, 32]);
  jobs.exit(201);
  jobs.join(100, 201, 18446744073709551614n);
  const member = jobs.memberStart.bind(jobs);
  jobs.memberStart = (job, pid) => {
    if (pid === 202) jobs.exit(pid);
    return member(job, pid);
  };
  expect(tree.members()).not.toContainEqual(before[1]);
  expect(tree.members()).toContainEqual({ pid: 201, group: 100, start: "18446744073709551614" });
  expect(tree.members().some(({ pid }) => pid === 202)).toBe(false);
  tree.force();
  clock.advance(killGraceMs);
  expect(clock.pending).toBe(0);
});

test.each(["containment", "resume", "limit"])(
  "a failure at %s releases a partial start without retry",
  async (step) => {
    const { jobs, clock, start } = setup();
    const suspend = vi.spyOn(jobs, "suspend");
    if (step === "containment")
      suspend.mockImplementation(() => {
        throw new Error("CreateProcessW failed with Windows error 5");
      });
    if (step === "limit")
      jobs.killOnClose = () => {
        throw new Error("SetInformationJobObject failed with Windows error 5");
      };
    if (step === "resume") {
      jobs.resume = () => {
        throw new Error("ResumeThread failed with Windows error 5");
      };
      const tree = start();
      const error = vi.fn();
      tree.child.once("error", error);
      await Promise.resolve();
      expect(error.mock.calls[0]![0].message).toContain("ResumeThread");
      expect(jobs.closed).toEqual(expect.arrayContaining([2n, 100n, 1100n]));
      expect(jobs.jobs.get(1n)?.size).toBe(0);
    } else {
      expect(start).toThrow(/Windows error 5/);
      expect(jobs.closed).toEqual([step === "limit" ? 1n : 2n]);
    }
    expect(suspend).toHaveBeenCalledTimes(step === "limit" ? 0 : 1);
    expect(jobs.resumed).toEqual([]);
    expect(clock.pending).toBe(0);
  },
);

test("a polite stop ends stdin once, shares completion and finishes early when empty", async () => {
  const { jobs, clock, start } = setup();
  const tree = start();
  await Promise.resolve();
  const stopping = tree.stop();
  expect(tree.stop()).toBe(stopping);
  expect(tree.child.stdin?.writableEnded).toBe(true);
  jobs.exit(100);
  clock.advance(25);
  await stopping;
  expect(jobs.killed).toEqual([]);
  expect(jobs.closed).toContain(2n);
  clock.advance(killGraceMs);
  expect(clock.pending).toBe(0);
});

test("failed inspection is not evidence of exit, even at the escalation deadline", async () => {
  const { jobs, clock, start, log } = setup();
  const tree = start();
  await Promise.resolve();
  jobs.query = () => {
    throw new Error("QueryInformationJobObject failed with Windows error 5");
  };
  expect(() => tree.members()).toThrow(/QueryInformation/);
  expect(tree.alive()).toBe(true);
  const stopping = tree.stop();
  clock.advance(killGraceMs - 1);
  expect(jobs.killed).toEqual([]);
  clock.advance(1);
  await stopping;
  tree.force();
  expect(jobs.killed).toEqual([2n]);
  expect(log).toHaveBeenCalledWith(expect.stringContaining("Windows error 5"));
  clock.advance(killGraceMs);
  expect(clock.pending).toBe(0);
});

test.each(["Linux", "macOS"])(
  "%s keeps detached group signals and ignores ESRCH",
  async (platform) => {
    const clock = new TestClock();
    const child = Object.assign(new ChildProcess(), { pid: 123, stdin: new PassThrough() });
    const spawn = vi.fn(() => child);
    const signal = vi.fn((_pid: number, _signal: NodeJS.Signals | 0) => {});
    const members =
      platform === "Linux"
        ? () => [{ pid: 124, group: 123, start: "77" }]
        : (group: number) => macGroupPrograms(group, "   124 123 77\n 125 125 88");
    const system = new Programs(
      false,
      { isFile: vi.fn(), checkExecute: vi.fn(), readLauncher: vi.fn() },
      { spawn, signal, members, clock },
    );
    const opts = { cwd: "/test", env: { ONLY: "yes" }, detached: true };
    const tree = startTree(system, system.start("agent", ["a b"]), opts);
    expect(spawn).toHaveBeenCalledExactlyOnceWith("agent", ["a b"], opts);
    expect(tree.members()).toEqual([{ pid: 124, group: 123, start: "77" }]);
    const done = tree.stop();
    clock.advance(killGraceMs - 1);
    expect(signal.mock.calls.filter(([, value]) => value)).toEqual([[-123, "SIGTERM"]]);
    clock.advance(1);
    await done;
    expect(signal).toHaveBeenLastCalledWith(-123, "SIGKILL");
    signal.mockImplementation(() => {
      throw Object.assign(new Error("gone"), { code: "ESRCH" });
    });
    expect(tree.alive()).toBe(false);
    expect(clock.pending).toBe(0);
  },
);

test("Windows supplies missing launch variables to a filtered command environment", () => {
  const parent = {
    HOMEDRIVE: "C:",
    HOMEPATH: "\\Users\\Ada",
    LOGONSERVER: "\\\\Domain",
    Path: "C:\\Tools",
    SYSTEMDRIVE: "C:",
    SystemRoot: "C:\\Windows",
    TEMP: "C:\\Temp",
    USERDOMAIN: "Domain",
    USERNAME: "Ada",
    UserProfile: "C:\\Users\\Ada",
    WINDIR: "C:\\Windows",
    UNRELATED: "private",
  };
  const env = { PATH: "D:\\Tools", systemROOT: "D:\\Windows", Temp: "", username: undefined };
  const input = windowsInput("tool.exe", [], { env }, parent);
  expect(input.env.toString("utf16le").split("\0")).toEqual([
    "HOMEDRIVE=C:",
    "HOMEPATH=\\Users\\Ada",
    "LOGONSERVER=\\\\Domain",
    "PATH=D:\\Tools",
    "SYSTEMDRIVE=C:",
    "systemROOT=D:\\Windows",
    "Temp=",
    "USERDOMAIN=Domain",
    "USERNAME=Ada",
    "USERPROFILE=C:\\Users\\Ada",
    "WINDIR=C:\\Windows",
    "",
    "",
  ]);
  const defaults = windowsInput("tool.exe", [], { env: {} }, parent);
  expect(defaults.env.toString("utf16le").split("\0")).toEqual(
    expect.arrayContaining(["PATH=C:\\Tools", "SYSTEMROOT=C:\\Windows", "TEMP=C:\\Temp"]),
  );
});

test("the native command line preserves empty words, embedded quotes and trailing slashes", () => {
  const input = windowsInput(
    "C:\\My Tools\\tool.exe",
    ["", "a b\\", 'a"b'],
    {
      env: { z: "終", gone: undefined, A: "" },
    },
    {},
  );
  expect(input.line.toString("utf16le")).toBe('"C:\\My Tools\\tool.exe" "" "a b\\\\" "a\\"b"\0');
  expect(input.env.toString("utf16le")).toBe("A=\0z=終\0\0");
  const batch = windowsInput("cmd.exe", ["/s", "/c", '""two words""'], {
    argv0: '"C:\\With Spaces\\cmd.exe"',
    windowsVerbatimArguments: true,
  });
  expect(batch.line.toString("utf16le")).toBe('"C:\\With Spaces\\cmd.exe" /s /c ""two words""\0');
  expect(() => windowsInput("agent.exe", ["secret\0argument"], {})).toThrow(
    /^CreateProcessW failed: embedded NUL\.$/,
  );
});

test.each([false, true])(
  "native startup inherits just the four pipes and applies both jobs atomically (failure=%s)",
  async (fail) => {
    const buffers = new Map<bigint, Buffer>();
    const attributes = new Map<number, Buffer>();
    const events: string[] = [];
    const closed: bigint[] = [];
    const pipes: PassThrough[] = [];
    let next = 0n;
    const dispatch = (signature: string) => {
      const name = /__stdcall (\w+)/.exec(signature)![1]!;
      return (...args: unknown[]) => {
        const buffer = (index: number) => args[index] as Buffer;
        events.push(name);
        switch (name) {
          case "CreateJobObjectW":
            expect(args).toEqual([null, null]);
            return ++next;
          case "SetInformationJobObject":
            expect(buffer(2).readUInt32LE(16)).toBe(0x2000);
            break;
          case "CreateNamedPipeW":
            expect(buffer(7).readUInt32LE(16)).toBe(1);
            return ++next;
          case "InitializeProcThreadAttributeList":
            buffer(3).writeBigUInt64LE(128n);
            break;
          case "UpdateProcThreadAttribute":
            attributes.set(Number(args[2]), Buffer.from(buffer(3)));
            break;
          case "CreateProcessW": {
            expect(args[4]).toBe(1);
            expect(args[5]).toBe(0x08080404);
            expect(args[7]).toBe("C:\\work");
            const info = buffer(8);
            expect(info.readUInt32LE()).toBe(112);
            expect(info.readUInt32LE(60)).toBe(0x101);
            const crt = buffers.get(info.readBigUInt64LE(72))!;
            expect(crt.readUInt32LE()).toBe(4);
            expect(crt.readBigUInt64LE(32)).toBe(6n);
            expect(info.subarray(80, 104)).toEqual(attributes.get(0x20002)!.subarray(0, 24));
            if (fail) return 0;
            buffer(9).writeBigUInt64LE(7n);
            buffer(9).writeBigUInt64LE(8n, 8);
            buffer(9).writeUInt32LE(99, 16);
            break;
          }
          case "QueryInformationJobObject":
            buffer(2).writeUInt32LE(1);
            buffer(2).writeUInt32LE(1, 4);
            buffer(2).writeBigUInt64LE(99n, 8);
            break;
          case "OpenProcess":
            return 9n;
          case "IsProcessInJob":
            buffer(2).writeUInt32LE(1);
            break;
          case "GetProcessTimes":
            buffer(1).writeBigUInt64LE(133000000000000001n);
            break;
          case "CloseHandle":
            closed.push(args[0] as bigint);
            break;
          case "GetLastError":
            return 5;
          case "WaitForSingleObject":
            return 0;
          case "GetExitCodeProcess":
            buffer(1).writeUInt32LE(17);
            break;
        }
        return 1;
      };
    };
    const jobs = windowsBindings(
      {
        load: () => ({ func: dispatch }),
        sizeof: () => 8,
        address(buffer) {
          const pointer = BigInt(100 + buffers.size);
          buffers.set(pointer, buffer);
          return pointer;
        },
      },
      () => {
        const pipe = new PassThrough();
        pipes.push(pipe);
        return pipe;
      },
    );
    const clock = new TestClock();
    const system = new Programs(
      true,
      { isFile: () => true, checkExecute: vi.fn(), readLauncher: vi.fn() },
      { jobs, clock },
    );
    const start = () =>
      startTree(system, system.start("C:\\app.exe", ["private-argument"]), {
        cwd: "C:\\work",
        env: { KEY: "private-value" },
        stdio: ["pipe", "pipe", "pipe", "pipe"],
      });
    if (fail) {
      expect(start).toThrow(/^CreateProcessW failed with Windows error 5$/);
      expect(events).not.toContain("ResumeThread");
      expect(closed).toEqual([3n, 4n, 5n, 6n, 2n]);
    } else {
      const tree = start();
      expect(tree.members()).toEqual([{ pid: 99, group: 99, start: "133000000000000001" }]);
      expect(events).not.toContain("ResumeThread");
      await Promise.resolve();
      expect(events).toContain("ResumeThread");
      expect(tree.child.exitCode).toBe(17);
      tree.force();
      clock.advance(killGraceMs);
      expect(closed).toEqual([3n, 4n, 5n, 6n, 9n, 8n, 7n, 2n]);
    }
    expect(pipes.every((pipe) => pipe.destroyed)).toBe(true);
    expect(events).toContain("DeleteProcThreadAttributeList");
    expect(attributes.get(0x20002)).toEqual(
      Buffer.from(new BigUint64Array([3n, 4n, 5n, 6n]).buffer),
    );
    expect(attributes.get(0x2000d)).toEqual(Buffer.from(new BigUint64Array([1n, 2n]).buffer));
    expect(clock.pending).toBe(0);
  },
);

test("a pipe that never connects cannot keep a suspended start or timer alive", async () => {
  const { jobs, clock, start } = setup();
  const suspend = jobs.suspend.bind(jobs);
  jobs.suspend = (...args) => {
    const child = suspend(...args);
    Object.assign(child.pipes[1]!, { connecting: true });
    return child;
  };
  const tree = start();
  const failed = vi.fn();
  tree.child.once("error", failed);
  await Promise.resolve();
  clock.advance(killGraceMs);
  expect(jobs.resumed).toEqual([]);
  expect(failed).toHaveBeenCalledTimes(1);
  expect(jobs.killed).toEqual([2n]);
  expect(jobs.closed).toEqual(expect.arrayContaining([2n, 100n, 1100n]));
  expect(clock.pending).toBe(0);
});

test("termination failure still closes the inner job and bounds a held pipe", async () => {
  const { jobs, clock, start, log } = setup();
  jobs.terminate = () => {
    throw new Error("TerminateJobObject failed with Windows error 5");
  };
  const tree = start();
  const closed = vi.fn();
  tree.child.once("close", closed);
  await Promise.resolve();
  tree.force();
  expect(log).toHaveBeenCalledWith("TerminateJobObject failed with Windows error 5");
  expect(jobs.jobs.get(1n)?.size).toBe(0);
  clock.advance(killGraceMs);
  expect(closed).toHaveBeenCalledExactlyOnceWith(1, null);
  expect(clock.pending).toBe(0);
});
