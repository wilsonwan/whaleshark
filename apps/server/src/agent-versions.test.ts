import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import {
  compareVersions,
  formatVersion,
  minimumVersions,
  parseVersion,
  readProgramVersion,
  runProgram,
} from "./agent-versions.ts";
import { TestClock } from "./test-sessions.ts";

let folder: string;

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "ws-versions-"));
});

afterEach(() => {
  rmSync(folder, { recursive: true, force: true });
});

function script(body: string): string {
  const path = join(folder, "program");
  writeFileSync(path, `#!/bin/sh\n${body}\n`);
  chmodSync(path, 0o755);
  return path;
}

function read(command: string, extra: { args?: string[]; env?: Record<string, string> } = {}) {
  const clock = new TestClock();
  const result = readProgramVersion({
    command,
    args: extra.args ?? [],
    env: { PATH: process.env.PATH ?? "/usr/bin:/bin", ...extra.env },
    cwd: folder,
    clock,
  });
  return { clock, result };
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

describe("readProgramVersion", () => {
  test("a program that prints the minimum version is equal to it", async () => {
    const { result } = read(script('echo "2.1.341 (Claude Code)"'));
    const version = await result;
    expect(version).toEqual([2, 1, 341]);
    expect(compareVersions(version!, minimumVersions.claudecode)).toBe(0);
  });

  test("an older program compares as older and a newer one as newer", async () => {
    const older = await read(script('echo "2.1.340"')).result;
    expect(compareVersions(older!, minimumVersions.claudecode)).toBeLessThan(0);
    const newer = await read(script('echo "2.2.0"')).result;
    expect(compareVersions(newer!, minimumVersions.claudecode)).toBeGreaterThan(0);
  });

  test("the program gets its arguments and then --version, and the environment it is given", async () => {
    const program = script('[ "$*" = "--bare --version" ] && echo "$FAKE_VERSION"');
    const { result } = read(program, { args: ["--bare"], env: { FAKE_VERSION: "3.4.5" } });
    expect(await result).toEqual([3, 4, 5]);
  });

  test("a program that prints no version is unreadable", async () => {
    expect(await read(script('echo "hello"')).result).toBeUndefined();
  });

  test("a program that exits with an error is unreadable, whatever it printed", async () => {
    expect(await read(script('echo "2.1.345"; exit 1')).result).toBeUndefined();
  });

  test("a program that does not exist is unreadable", async () => {
    expect(await read(join(folder, "missing")).result).toBeUndefined();
  });

  test("the version is read from stdout only", async () => {
    expect(await read(script('echo "9.9.9" >&2; echo "no version"')).result).toBeUndefined();
  });

  test("output past 64 KiB is not read", async () => {
    const program = script('head -c 70000 /dev/zero | tr "\\0" x; echo " 2.1.345"');
    expect(await read(program).result).toBeUndefined();
  });

  test("a program that never exits is killed after 10 seconds and gives nothing", async () => {
    const pidFile = join(folder, "pid");
    const { clock, result } = read(script(`echo $$ > "${pidFile}"; exec sleep 600`));
    await vi.waitFor(() => {
      expect(existsSync(pidFile) && readFileSync(pidFile, "utf8").endsWith("\n")).toBe(true);
    });
    const pid = Number(readFileSync(pidFile, "utf8"));
    expect(alive(pid)).toBe(true);
    clock.advance(9_999);
    expect(alive(pid)).toBe(true);
    clock.advance(1);
    expect(await result).toBeUndefined();
    await vi.waitFor(() => expect(alive(pid)).toBe(false));
  });
});

describe("parseVersion", () => {
  test.each([
    ["2.1.345 (Claude Code)", [2, 1, 345]],
    ["claude v10.20.30-beta.1", [10, 20, 30]],
    ["first 1.2.3 then 4.5.6", [1, 2, 3]],
    ["1.2.3.4", [1, 2, 3]],
    ["\n  7.8.9\n", [7, 8, 9]],
  ])("%j gives %j", (text, expected) => {
    expect(parseVersion(text)).toEqual(expected);
  });

  test.each(["", "1.2", "a.b.c", "version 12", "1234567890.1.1", "1.2.x"])(
    "%j gives nothing",
    (text) => {
      expect(parseVersion(text)).toBeUndefined();
    },
  );
});

describe("compareVersions and formatVersion", () => {
  test("compares part by part, the major part first", () => {
    expect(compareVersions([2, 0, 0], [1, 9, 9])).toBeGreaterThan(0);
    expect(compareVersions([1, 2, 0], [1, 10, 0])).toBeLessThan(0);
    expect(compareVersions([1, 2, 3], [1, 2, 4])).toBeLessThan(0);
    expect(compareVersions([1, 2, 3], [1, 2, 3])).toBe(0);
  });

  test("formats with dots", () => {
    expect(formatVersion(minimumVersions.claudecode)).toBe("2.1.341");
  });
});

describe("runProgram", () => {
  const env = { PATH: process.env.PATH ?? "/usr/bin:/bin" };

  test("gives the exit code and stdout of a program that exits with an error", async () => {
    const output = await runProgram({
      command: script('echo "{}"; exit 3'),
      args: [],
      env,
      cwd: folder,
      clock: new TestClock(),
    });
    expect(output).toEqual({ code: 3, stdout: "{}\n" });
  });

  test("keeps at most 64 KiB of stdout", async () => {
    const output = await runProgram({
      command: script("head -c 200000 /dev/zero | tr '\\0' x"),
      args: [],
      env,
      cwd: folder,
      clock: new TestClock(),
    });
    expect(output?.stdout).toHaveLength(64 * 1024);
  });

  test("with its output discarded, the program writes to the null device, and only its exit code is given", async () => {
    const result = await runProgram({
      command: script(
        "echo secret; [ /dev/stdout -ef /dev/null ] && [ /dev/stderr -ef /dev/null ] && exit 3",
      ),
      args: [],
      env,
      cwd: folder,
      clock: new TestClock(),
      discardOutput: true,
    });
    expect(result).toEqual({ code: 3, stdout: "" });
  });

  test("an aborted signal ends the program's group and gives undefined", async () => {
    const pidFile = join(folder, "pid");
    const controller = new AbortController();
    const result = runProgram({
      command: script(`echo $$ > ${pidFile}; exec sleep 30`),
      args: [],
      env,
      cwd: folder,
      clock: new TestClock(),
      signal: controller.signal,
    });
    while (!existsSync(pidFile) || readFileSync(pidFile, "utf8") === "") {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    const pid = Number(readFileSync(pidFile, "utf8"));
    controller.abort();
    expect(await result).toBeUndefined();
    while (alive(pid)) await new Promise((resolve) => setTimeout(resolve, 10));
  });

  test("a signal already aborted starts nothing", async () => {
    const marker = join(folder, "ran");
    const result = await runProgram({
      command: script(`touch ${marker}`),
      args: [],
      env,
      cwd: folder,
      clock: new TestClock(),
      signal: AbortSignal.abort(),
    });
    expect(result).toBeUndefined();
    expect(existsSync(marker)).toBe(false);
  });
});
