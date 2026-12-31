import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  onTestFinished,
  test,
  vi,
} from "vite-plus/test";
import {
  compareVersions,
  parseVersion,
  readProgramVersion,
  minimumVersions,
  readExitCode,
  runProgram,
  removedOrAbsent,
} from "./agent-versions.ts";
import { TestClock } from "./test-sessions.ts";
import {
  fakeProgram,
  isolatedEnvironment,
  removeIsolatedEnvironment,
  temporaryFolder,
} from "./test-support.ts";
import { systemSessionClock } from "./timeline.ts";

let folder: string;
let remove: () => Promise<void>;

beforeEach(async () => {
  ({ path: folder, remove } = await temporaryFolder());
});

afterEach(() => remove());
afterAll(removeIsolatedEnvironment);

function program(source: string, args: string[] = []) {
  return {
    ...fakeProgram(folder, source, args),
    env: isolatedEnvironment(),
    cwd: folder,
    clock: systemSessionClock,
  };
}

function read(text: string, code = 0) {
  return readProgramVersion(
    program(
      `
    import { writeSync } from "node:fs";
    writeSync(1, process.argv[2]);
    process.exitCode = ${code};
  `,
      [text],
    ),
  );
}

const sleeper = `
  import {writeFileSync} from "node:fs";
  writeFileSync("pid", process.pid + "\\n");
  setTimeout(() => {}, 600_000);
`;

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

describe("readProgramVersion", () => {
  test("an older program compares as older and a newer one as newer", async () => {
    const older = await read("2.1.340");
    expect(compareVersions(older!, minimumVersions.claudecode)).toBeLessThan(0);
    const newer = await read("2.2.0");
    expect(compareVersions(newer!, minimumVersions.claudecode)).toBeGreaterThan(0);
  });

  test("the program gets its arguments and then --version, and the environment it is given", async () => {
    const options = program(
      `
      import { writeSync } from "node:fs";
      if (JSON.stringify(process.argv.slice(2)) === '["--bare","--version"]') writeSync(1, process.env.FAKE_VERSION);
    `,
      ["--bare"],
    );
    const result = readProgramVersion({
      ...options,
      env: { ...options.env, FAKE_VERSION: "3.4.5" },
    });
    expect(await result).toEqual([3, 4, 5]);
  });

  test("a program that prints no version is unreadable", async () => {
    expect(await read("hello")).toBeUndefined();
  });

  test("a program that exits with an error is unreadable, whatever it printed", async () => {
    expect(await read("2.1.345", 1)).toBeUndefined();
  });

  test("the version is read from stdout only", async () => {
    expect(
      await readProgramVersion(
        program(`
      import { writeSync } from "node:fs";
      writeSync(2,"9.9.9");
      writeSync(1,"no version");
    `),
      ),
    ).toBeUndefined();
  });

  test("a program that never exits is killed after 10 seconds and gives nothing", async () => {
    const pidFile = join(folder, "pid");
    const clock = new TestClock();
    const result = readProgramVersion({ ...program(sleeper), clock });
    onTestFinished(() => clock.advance(10_000));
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
    ["claude v10.20.30-beta.1", [10, 20, 30]],
    ["first 1.2.3 then 4.5.6", [1, 2, 3]],
  ])("%j gives %j", (text, expected) => {
    expect(parseVersion(text)).toEqual(expected);
  });

  test.each(["1.2", "1.2.x"])("%j gives nothing", (text) => {
    expect(parseVersion(text)).toBeUndefined();
  });
});

describe("compareVersions and formatVersion", () => {
  test("compares part by part, the major part first", () => {
    expect(compareVersions([2, 0, 0], [1, 9, 9])).toBeGreaterThan(0);
    expect(compareVersions([1, 2, 0], [1, 10, 0])).toBeLessThan(0);
    expect(compareVersions([1, 2, 3], [1, 2, 4])).toBeLessThan(0);
    expect(compareVersions([1, 2, 3], [1, 2, 3])).toBe(0);
  });
});

test.each(["", "\n"])(
  "a missing conversation on stderr accepts the exact line ending %j",
  async (suffix) => {
    const expected = 'Error: conversation "test" not found';
    const options = program(
      `
      import { writeSync } from "node:fs";
      writeSync(2, process.argv[2]);
      process.exitCode = 1;
    `,
      [expected + suffix],
    );
    expect(await removedOrAbsent(options, expected)).toBe(true);
  },
);

test("gives undefined for a program that cannot be started", async () => {
  const env = isolatedEnvironment();
  expect(
    await readExitCode({
      command: join(folder, "nothing"),
      args: [],
      env,
      cwd: folder,
      clock: new TestClock(),
    }),
  ).toBeUndefined();
});

describe("runProgram", () => {
  test("keeps at most 64 KiB of stdout", async () => {
    const output = await runProgram(
      program('import {writeFileSync} from "node:fs"; writeFileSync(1,"x".repeat(200000))'),
    );
    expect(output?.stdout).toHaveLength(64 * 1024);
  });

  test("an aborted signal ends the program's group and gives undefined", async () => {
    const pidFile = join(folder, "pid");
    const controller = new AbortController();
    onTestFinished(() => controller.abort());
    const result = runProgram({
      ...program(sleeper),
      signal: controller.signal,
    });
    await vi.waitFor(() => expect(readFileSync(pidFile, "utf8")).toMatch(/^\d+\n$/));
    const pid = Number(readFileSync(pidFile, "utf8"));
    controller.abort();
    expect(await result).toBeUndefined();
    await vi.waitFor(() => expect(alive(pid)).toBe(false));
  });

  test("a signal already aborted starts nothing", async () => {
    const marker = join(folder, "ran");
    const result = await runProgram({
      ...program('import {writeFileSync} from "node:fs"; writeFileSync("ran","");'),
      signal: AbortSignal.abort(),
    });
    expect(result).toBeUndefined();
    expect(existsSync(marker)).toBe(false);
  });
});
