import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import {
  AgentEnvironments,
  environmentReader,
  inheritedAgentVariables,
  readLoginShellEnvironment,
  serverEnvironmentReader,
  userShell,
  type AgentEnvironment,
  type RegistryReader,
} from "./agent-environment.ts";
import { phoneVariable } from "./attach.ts";
import { agentVariable } from "./agent-programs.ts";
import { terminalLaunchVariable, terminalVariable } from "./terminals/host-protocol.ts";
import { Programs } from "./program.ts";
import { agentEnvironment } from "./variables.ts";
import { TestClock } from "./test-sessions.ts";

let folder: string;

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "ws-environment-"));
});

afterEach(() => {
  rmSync(folder, { recursive: true, force: true });
});

const runShell = `[ "$1" = -l ] && [ "$2" = -c ] || exit 64\nexec /bin/sh -c "$3"`;

function shell(body: string): string {
  const path = join(folder, "shell");
  writeFileSync(path, `#!/bin/sh\n${body}\n`);
  chmodSync(path, 0o755);
  return path;
}

const baseEnv = { PATH: process.env.PATH ?? "/usr/bin:/bin" };

function readWith(
  path: string,
  env: Record<string, string> = {},
  options: { clock?: TestClock; timeoutMs?: number } = {},
) {
  return readLoginShellEnvironment({
    shell: path,
    env: { ...baseEnv, ...env },
    folder,
    clock: options.clock ?? new TestClock(),
    ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
  });
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

describe("userShell", () => {
  test("SHELL wins", () => {
    expect(userShell({ SHELL: "/bin/zsh" }, () => "/bin/fish")).toBe("/bin/zsh");
  });

  test("an empty SHELL falls back to the account's shell", () => {
    expect(userShell({ SHELL: "" }, () => "/bin/fish")).toBe("/bin/fish");
    expect(userShell({}, () => "/bin/fish")).toBe("/bin/fish");
  });

  test("without either it is /bin/sh", () => {
    expect(userShell({}, () => undefined)).toBe("/bin/sh");
    expect(userShell({}, () => "")).toBe("/bin/sh");
    expect(
      userShell({}, () => {
        throw new Error("no account");
      }),
    ).toBe("/bin/sh");
  });
});

describe("readLoginShellEnvironment", () => {
  test("reads the environment the shell ends up with, past what its start files print", async () => {
    const path = shell(`echo "Welcome back"\necho "NOT=an entry" >&2\n${runShell}`);
    const environment = await readWith(path, { GREETING: "hello" });
    expect(environment.GREETING).toBe("hello");
    expect(environment.PATH).toBe(baseEnv.PATH);
    expect(Object.keys(environment).some((name) => name.includes("Welcome"))).toBe(false);
  });

  test("a start file's greeting that looks like an entry is not one", async () => {
    const path = shell(`printf 'FAKE=1\\0'\n${runShell}`);
    expect((await readWith(path)).FAKE).toBeUndefined();
  });

  test("text after the last NUL is discarded, and an entry without a name or an equals sign is skipped", async () => {
    const path = shell(
      `sh -c "\${3%%;*}"\nprintf 'A=1\\000=noname\\000novalue\\000B=\\000trailing=junk'`,
    );
    expect(await readWith(path)).toEqual({ A: "1", B: "" });
  });

  test("a value with line breaks keeps them", async () => {
    const path = shell(runShell);
    const environment = await readWith(path, { MULTI: "one\ntwo\n\nthree\n" });
    expect(environment.MULTI).toBe("one\ntwo\n\nthree\n");
  });

  test("a value with an equals sign keeps everything after the first", async () => {
    const environment = await readWith(shell(runShell), { SPLIT: "a=b=c" });
    expect(environment.SPLIT).toBe("a=b=c");
  });

  test("the shell runs in the home folder, with no input", async () => {
    const path = shell(`cat > /dev/null\nexport WHERE="$(pwd -P)"\n${runShell}`);
    const environment = await readWith(path);
    expect(environment.WHERE).toBe(realpathSync(folder));
  });

  test("the variables Claude Code sets and the id of a phone are gone", async () => {
    const names = [
      ...inheritedAgentVariables,
      phoneVariable,
      agentVariable,
      terminalVariable,
      terminalLaunchVariable,
    ];
    const set = Object.fromEntries(names.map((name) => [name, "1"]));
    const environment = await readWith(shell(runShell), { ...set, KEPT: "yes" });
    for (const name of names) expect(environment).not.toHaveProperty(name);
    expect(environment.KEPT).toBe("yes");
  });

  test("a shell that exits with an error rejects with its exit code", async () => {
    await expect(readWith(shell("echo SECRET_VALUE\nexit 1"))).rejects.toThrow(
      "the login shell exited with exit code 1",
    );
  });

  test("a shell that prints no environment rejects", async () => {
    await expect(readWith(shell("exit 0"))).rejects.toThrow(
      "the login shell's output could not be read",
    );
  });

  test("a shell that does not exist rejects with the operating system's reason", async () => {
    await expect(readWith(join(folder, "missing"))).rejects.toThrow(
      /^the login shell could not be started: .*ENOENT/,
    );
  });

  test("output over 4 MiB rejects and ends the shell", async () => {
    const path = shell(`head -c 5242880 /dev/zero | tr "\\0" x\nexec sleep 600`);
    await expect(readWith(path)).rejects.toThrow("the login shell printed more than 4 MiB");
  });

  test("a shell that hangs is killed after 10 seconds and rejects", async () => {
    const pidFile = join(folder, "pid");
    const path = shell(`echo $$ > "${pidFile}"\nexec sleep 600`);
    const clock = new TestClock();
    const read = readWith(path, {}, { clock });
    const outcome = expect(read).rejects.toThrow(
      "the login shell did not finish within 10 seconds",
    );
    await vi.waitFor(() => {
      expect(existsSync(pidFile) && readFileSync(pidFile, "utf8").endsWith("\n")).toBe(true);
    });
    const pid = Number(readFileSync(pidFile, "utf8"));
    clock.advance(9_999);
    expect(alive(pid)).toBe(true);
    clock.advance(1);
    await outcome;
    await vi.waitFor(() => expect(alive(pid)).toBe(false));
  });
});

describe("serverEnvironmentReader", () => {
  test("gives the server's environment without the variables Claude Code sets", async () => {
    vi.stubEnv("CLAUDECODE", "1");
    vi.stubEnv("WHALESHARK_TEST_KEPT", "yes");
    try {
      const environment = await serverEnvironmentReader();
      expect(environment).not.toHaveProperty("CLAUDECODE");
      expect(environment.WHALESHARK_TEST_KEPT).toBe("yes");
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe("AgentEnvironments", () => {
  function setup(reads: Array<AgentEnvironment | Error>, programs?: string) {
    const clock = new TestClock();
    const logs: string[] = [];
    let calls = 0;
    const environments = new AgentEnvironments({
      programs,
      read: () => {
        const next = reads[Math.min(calls++, reads.length - 1)] as AgentEnvironment | Error;
        return next instanceof Error ? Promise.reject(next) : Promise.resolve(next);
      },
      fallback: () => ({
        OWN: "server",
        CLAUDECODE: "1",
        GONE: undefined,
        INVOCATION_ID: "service",
        TEST_TOKEN: "made-up",
        WHALESHARK_SESSION: "session",
        NOTIFY_SOCKET: "socket",
        JOURNAL_STREAM: "stream",
        LISTEN_PID: "1",
        LISTEN_FDS: "1",
        LISTEN_FDNAMES: "name",
        TEST_SECRET: "made-up",
        TEST_API_KEY: "made-up",
        TEST_PASSWORD: "made-up",
        TEST_PASSPHRASE: "made-up",
        TEST_PASSWD: "made-up",
        TEST_SESSION_ID: "made-up",
      }),
      clock,
      log: (line) => logs.push(line),
    });
    return { environments, clock, logs, calls: () => calls };
  }

  test("the server's own programs come after every folder of the person", async () => {
    const { environments } = setup([{ PATH: "/usr/bin:/bin" }], "/data/bin");
    expect(await environments.get()).toEqual({ PATH: "/usr/bin:/bin:/data/bin" });
    const known = setup([{ PATH: "/data/bin:/bin" }], "/data/bin").environments;
    expect(await known.get()).toEqual({ PATH: "/data/bin:/bin" });
    const bare = setup([{ A: "1" }], "/data/bin").environments;
    expect(await bare.get()).toEqual({ A: "1" });
  });

  test("a success is kept even after a long time", async () => {
    const { environments, clock, calls } = setup([{ A: "1" }, { A: "2" }]);
    await environments.get();
    clock.advance(10 * 60_000);
    expect(await environments.get()).toEqual({ A: "1" });
    expect(calls()).toBe(1);
  });

  test("calls that overlap share one read", async () => {
    const { environments, calls } = setup([{ A: "1" }]);
    const results = await Promise.all([environments.get(), environments.get(), environments.get()]);
    expect(results.map((result) => result.A)).toEqual(["1", "1", "1"]);
    expect(calls()).toBe(1);
  });

  test("a read loses the variables Claude Code sets", async () => {
    const { environments } = setup([{ A: "1", CLAUDECODE: "1", CLAUDE_CODE_ENTRYPOINT: "cli" }]);
    expect(await environments.get()).toEqual({ A: "1" });
  });

  test("a failure logs one line and gives the fallback without the removed variables", async () => {
    const { environments, logs } = setup([new Error("the login shell exited with exit code 1")]);
    expect(await environments.get()).toEqual({ OWN: "server" });
    expect(logs).toEqual([
      "Cannot read the environment of the login shell, so agents start with the server's own: the login shell exited with exit code 1",
    ]);
  });

  test("after 60 seconds the next call reads again, and a success is then kept", async () => {
    const { environments, clock, logs, calls } = setup([new Error("no"), { A: "1" }]);
    await environments.get();
    clock.advance(60_000);
    expect(await environments.get()).toEqual({ A: "1" });
    expect(await environments.get()).toEqual({ A: "1" });
    expect(calls()).toBe(2);
    expect(logs).toHaveLength(1);
  });

  test("after a failure, the next call reads again when the clock was put back", async () => {
    const { environments, clock } = setup([new Error("no"), { A: "1" }]);
    await environments.get();
    clock.jump(-1);
    expect(await environments.get()).toEqual({ A: "1" });
  });

  test("a second failure logs again and waits another 60 seconds from it", async () => {
    const { environments, clock, logs, calls } = setup([new Error("no"), new Error("again")]);
    await environments.get();
    clock.advance(60_000);
    await environments.get();
    expect(logs).toHaveLength(2);
    clock.advance(59_999);
    await environments.get();
    expect(calls()).toBe(2);
    clock.advance(1);
    await environments.get();
    expect(calls()).toBe(3);
  });
});

describe("Windows environment", () => {
  const system = new Programs(true, {
    isFile: vi.fn(),
    checkExecute: vi.fn(),
    readLauncher: vi.fn(),
  });
  const machine = {
    kind: "ExpandString",
    value: '%sYStEmROot%\\bin;"D:\\Program Files\\tools";C:/Last',
  };
  const user = { kind: "String", value: "%Profile%\\Tools;d:/program files/tools/;C:\\users" };
  const source = {
    SyStemRoot: "C:\\Windows",
    PROFILE: "E:\\My Home",
    Path: "D:\\old",
    PATH: "D:\\older",
    path: ';"c:/windows/BIN/";.;;C:local;\\root;relative;C:\\%missing%;\\\\host\\share;//share/folder;D:\\own;c:\\LAST',
    Kept: "yes",
    Gone: undefined,
    ...Object.fromEntries(
      [
        ...inheritedAgentVariables,
        agentVariable,
        phoneVariable,
        terminalVariable,
        terminalLaunchVariable,
      ].map((name) => [name.toLowerCase(), "private"]),
    ),
  };

  function setup(registry: RegistryReader, env: NodeJS.ProcessEnv = source, programs?: string) {
    const clock = new TestClock();
    const log = vi.fn();
    const environments = new AgentEnvironments({
      system,
      read: environmentReader({ system, env, registry }),
      fallback: () => env,
      programs,
      clock,
      log,
    });
    return { environments, clock, log };
  }

  test("machine, user and inherited folders keep their first spelling and the server folder goes last once", async () => {
    const before = { ...source };
    const { environments, log } = setup(async () => [machine, user], source, "c:\\last");
    const env = await environments.get();
    expect(env).toEqual({
      SyStemRoot: source.SyStemRoot,
      PROFILE: source.PROFILE,
      Kept: "yes",
      PATH: "C:\\Windows\\bin;D:\\Program Files\\tools;E:\\My Home\\Tools;C:\\users;D:\\own;C:/Last",
    });
    expect(source).toEqual(before);
    expect(log).not.toHaveBeenCalled();
    const agent = () => ({ env: { Path: "F:\\agent" }, secrets: [] });
    const project = { env: { path: "G:\\project" }, secrets: [] };
    const { PATH: _, ...other } = env;
    expect(agentEnvironment(env, "a", agent, undefined, system).env).toEqual({
      ...other,
      ...agent().env,
    });
    expect(agentEnvironment(env, "a", agent, project, system).env).toEqual({
      ...other,
      ...project.env,
    });
  });

  test("missing and non-string values contribute nothing, even without an inherited path", async () => {
    const { environments, log } = setup(
      async () => [null, { kind: "MultiString", value: ["D:\\ignore"] }],
      {},
      "C:\\server",
    );
    expect(await environments.get()).toEqual({ PATH: "C:\\server" });
    expect(log).not.toHaveBeenCalled();
    const empty = setup(async () => [null, null], { Path: ";.;relative" });
    expect(await empty.environments.get()).toEqual({ PATH: "" });
  });

  test.each(["machine", "user"])(
    "an unreadable %s key leaves the other path and filtered fallback usable",
    async (key) => {
      const kept = { kind: "String", value: "D:\\tools" };
      const { environments, log } = setup(
        async () => (key === "machine" ? [false, kept] : [kept, false]),
        {
          Path: "E:\\own;.;\\\\host\\share",
          notify_socket: "private",
          test_Token: "private",
          whaleshark_data: "private",
          ClaudeCode: "private",
        },
      );
      expect(await environments.get()).toEqual({ PATH: "D:\\tools;E:\\own" });
      expect(log).toHaveBeenCalledExactlyOnceWith(expect.stringContaining(key + " Path"));
    },
  );

  test("a failed process never logs its output, shares fallback and retries after a minute", async () => {
    const registry = vi
      .fn<() => Promise<[null, typeof user]>>()
      .mockRejectedValueOnce(new Error("private output including " + source.PROFILE))
      .mockResolvedValue([null, user]);
    const { environments, clock, log } = setup(registry);
    expect((await environments.get()).PATH).toBe("c:/windows/BIN/;D:\\own;c:\\LAST");
    clock.advance(59_999);
    expect((await environments.get("check")).PATH).toBe("c:/windows/BIN/;D:\\own;c:\\LAST");
    expect(registry).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledExactlyOnceWith(
      "Cannot read the machine and user Path from the Windows registry. Using the remaining folders.",
    );
    clock.advance(1);
    expect((await environments.get()).PATH).toContain("E:\\My Home\\Tools");
    expect(registry).toHaveBeenCalledTimes(2);
  });

  test("installation discards an in-flight snapshot and a previous failure before the next lookup", async () => {
    const registry = vi
      .fn<RegistryReader>()
      .mockResolvedValueOnce([null, null])
      .mockRejectedValueOnce(new Error("unavailable"))
      .mockResolvedValue([null, { kind: "String", value: "D:\\new" }]);
    const { environments } = setup(registry, { Path: "D:\\old" });
    const old = environments.get();
    await environments.afterInstall();
    expect(await old).toEqual({ PATH: "D:\\old" });
    expect(await environments.get()).toEqual({ PATH: "D:\\old" });
    expect(registry).toHaveBeenCalledTimes(2);
    await environments.afterInstall();
    expect(await environments.get()).toEqual({ PATH: "D:\\new;D:\\old" });
  });

  test("concurrent checks share each read, while ordinary lookups reuse it", async () => {
    let value = "D:\\first";
    const registry = vi.fn(async (): Promise<[null, typeof user]> => [null, { ...user, value }]);
    const { environments, clock } = setup(registry, {});
    const read = () => environments.get("check");
    expect(await Promise.all([read(), read(), environments.get()])).toEqual(
      Array(3).fill({ PATH: value }),
    );
    value = "E:\\later";
    expect(await environments.get()).toEqual({ PATH: "D:\\first" });
    expect(await Promise.all([read(), read()])).toEqual(Array(2).fill({ PATH: value }));
    expect(registry).toHaveBeenCalledTimes(2);
    value = "G:\\tool";
    clock.advance(60_000);
    expect(await environments.get()).toEqual({ PATH: value });
    expect(registry).toHaveBeenCalledTimes(3);
  });
});

test("the Linux and macOS production reader keeps the login shell result across fresh checks and installs", async () => {
  const system = new Programs(false, {
    isFile: vi.fn(),
    checkExecute: vi.fn(),
    readLauncher: vi.fn(),
  });
  const clock = new TestClock();
  const env = { ...baseEnv, SHELL: shell(`export FIRST=yes\n${runShell}`) };
  const registry = vi.fn();
  const read = vi.fn(environmentReader({ system, env, home: () => folder, clock, registry }));
  const environments = new AgentEnvironments({
    system,
    read,
    clock,
    fallback: () => ({}),
    log: vi.fn(),
  });
  expect((await environments.get()).FIRST).toBe("yes");
  clock.advance(600_000);
  await environments.afterInstall();
  expect((await environments.get("check")).FIRST).toBe("yes");
  expect(read).toHaveBeenCalledTimes(1);
  expect(registry).not.toHaveBeenCalled();
});
