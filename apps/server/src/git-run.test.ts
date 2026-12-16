import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { getEventListeners } from "node:events";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import type { AgentEnvironment } from "./agent-environment.ts";
import {
  gitBusyMessage,
  gitEnvironment,
  gitMessage,
  gitOptions,
  gitRunner,
  maxRunningGit,
  maxWaitingGit,
  minimumGitVersion,
  missingGitMessage,
  oldGitMessage,
  type GitCommand,
  type GitOutput,
  type RunGit,
} from "./git-run.ts";
import { MethodError } from "./method-error.ts";
import { TestClock } from "./test-sessions.ts";

const systemPath = "/usr/bin:/bin";

let root: string;
let programs: string;
let work: string;
let clock: TestClock;
let environment: Record<string, string>;
let run: RunGit;

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "ws-gitrun-")));
  programs = join(root, "programs");
  work = join(root, "work");
  mkdirSync(programs);
  mkdirSync(work);
  clock = new TestClock();
  environment = { PATH: `${programs}:${systemPath}` };
  run = gitRunner({ environment: () => Promise.resolve(environment), clock });
});

afterEach(() => {
  for (const name of readdirSync(programs)) {
    if (!name.endsWith(".pid")) continue;
    const pid = Number(readFileSync(join(programs, name), "utf8"));
    if (!Number.isInteger(pid) || pid <= 1) continue;
    for (const target of [-pid, pid]) {
      try {
        process.kill(target, "SIGKILL");
      } catch {
        continue;
      }
    }
  }
  rmSync(root, { recursive: true, force: true });
});

const optionCount = gitOptions.length;

function fakeGit(body: string, version = "git version 2.45.1"): void {
  writeFileSync(join(programs, "version"), `${version}\n`);
  const path = join(programs, "git");
  writeFileSync(
    path,
    `#!/bin/sh
dir="\${0%/*}"
for last; do :; done
if [ "$last" = "--version" ]; then
  echo x >> "$dir/version-calls"
  echo "$GIT_TERMINAL_PROMPT" > "$dir/version-prompt"
  while [ -f "$dir/version-hold" ] && [ ! -f "$dir/version-go" ]; do sleep 0.02; done
  read line < "$dir/version"
  echo "$line"
  exit 0
fi
case " $* " in *" config --show-scope "*) exit 1 ;; esac
${body}
`,
  );
  chmodSync(path, 0o755);
}

const hold = `
shift ${optionCount}
echo $$ > "$dir/hold-$2.pid"
while [ ! -f "$dir/release-$2" ]; do sleep 0.02; done
`;

function call(args: readonly string[], extra: Partial<GitCommand> = {}): Promise<GitOutput> {
  return run({
    cwd: work,
    args,
    startedAt: clock.now(),
    timeLimitMs: 30_000,
    maxStdout: 1024 * 1024,
    overflow: "fail",
    ...extra,
  });
}

function versionCalls(): number {
  const path = join(programs, "version-calls");
  return existsSync(path) ? readFileSync(path, "utf8").split("\n").length - 1 : 0;
}

function started(): number[] {
  return readdirSync(programs)
    .map((name) => /^hold-(\d+)\.pid$/.exec(name)?.[1])
    .filter((id): id is string => id !== undefined)
    .map(Number)
    .sort((a, b) => a - b);
}

function release(id: number): void {
  writeFileSync(join(programs, `release-${id}`), "");
}

async function readPid(path: string): Promise<number> {
  await vi.waitFor(() => {
    expect(existsSync(path) && readFileSync(path, "utf8").endsWith("\n")).toBe(true);
  });
  return Number(readFileSync(path, "utf8"));
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function outcome(promise: Promise<unknown>): Promise<unknown> {
  const pending = Symbol("pending");
  const result = await Promise.race([
    promise.then(
      (value) => ({ value }),
      (error: unknown) => ({ error }),
    ),
    new Promise<symbol>((resolve) => setImmediate(() => resolve(pending))),
  ]);
  return result === pending ? "pending" : result;
}

async function failure(promise: Promise<unknown>): Promise<MethodError> {
  const error = await promise.then(
    () => undefined,
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(MethodError);
  return error as MethodError;
}

function parseEnvironment(text: string): Record<string, string> {
  const variables: Record<string, string> = {};
  for (const line of text.split("\n")) {
    const equals = line.indexOf("=");
    if (equals > 0) variables[line.slice(0, equals)] = line.slice(equals + 1);
  }
  return variables;
}

const keptNames = [
  "GIT_CONFIG_GLOBAL",
  "GIT_CONFIG_SYSTEM",
  "GIT_CONFIG_NOSYSTEM",
  "GIT_SSH",
  "GIT_SSH_COMMAND",
  "GIT_SSH_VARIANT",
  "GIT_SSL_CAINFO",
  "GIT_SSL_CAPATH",
  "GIT_PROXY_COMMAND",
  "GIT_EXEC_PATH",
  "GIT_AUTHOR_NAME",
  "GIT_AUTHOR_EMAIL",
  "GIT_COMMITTER_NAME",
  "GIT_COMMITTER_EMAIL",
];

const leftOver: AgentEnvironment = {
  GIT_DIR: "/elsewhere/.git",
  GIT_INDEX_FILE: "/elsewhere/index",
  GIT_WORK_TREE: "/elsewhere",
  GIT_CONFIG_PARAMETERS: "'core.pager=less'",
  GIT_EXTERNAL_DIFF: "/bin/diff",
  GIT_OBJECT_DIRECTORY: "/elsewhere/objects",
  GIT_CONFIG_COUNT: "1",
  GIT_TRACE: "1",
  GIT_ANYTHING: "x",
};

const configuration: AgentEnvironment = Object.fromEntries(
  keptNames.map((name) => [name, `kept ${name}`]),
);

const userChoices: AgentEnvironment = {
  PATH: "/the/user/bin",
  HOME: "/home/someone",
  LANG: "en_GB.UTF-8",
  LC_CTYPE: "en_GB.UTF-8",
  GITHUB_TOKEN: "token",
  EDITOR: "vim",
};

const prompting: AgentEnvironment = {
  GIT_TERMINAL_PROMPT: "1",
  GIT_ASKPASS: "/ask",
  SSH_ASKPASS: "/ssh-ask",
  SSH_ASKPASS_REQUIRE: "force",
  GCM_INTERACTIVE: "always",
  GIT_EDITOR: "vim",
  GIT_SEQUENCE_EDITOR: "vim",
  GIT_MERGE_AUTOEDIT: "yes",
  GIT_PAGER: "less",
  PAGER: "less",
  LC_ALL: "de_DE.UTF-8",
  LANGUAGE: "de",
  LC_MESSAGES: "fr_FR.UTF-8",
};

const fixed: AgentEnvironment = {
  GIT_TERMINAL_PROMPT: "0",
  GIT_ASKPASS: "",
  SSH_ASKPASS_REQUIRE: "never",
  GCM_INTERACTIVE: "never",
  GIT_EDITOR: "false",
  GIT_SEQUENCE_EDITOR: "false",
  GIT_MERGE_AUTOEDIT: "no",
  GIT_PAGER: "cat",
  PAGER: "cat",
  LC_MESSAGES: "C",
};

describe("gitEnvironment", () => {
  test("keeps the user's choices, drops every other GIT_ variable and fixes what stops prompts", () => {
    const result = gitEnvironment({ ...userChoices, ...configuration, ...leftOver, ...prompting });
    expect(result).toEqual({ ...userChoices, ...configuration, ...fixed });
  });

  test("gives the same result for an environment without the variables it sets", () => {
    expect(gitEnvironment({ PATH: "/bin" })).toEqual({ PATH: "/bin", ...fixed });
  });

  test("does not change the environment it is given", () => {
    const base = { ...leftOver, ...prompting };
    const copy = { ...base };
    gitEnvironment(base);
    expect(base).toEqual(copy);
  });

  test("local comparisons disable lazy fetch and transports only for their own command", async () => {
    fakeGit("env");
    const local = parseEnvironment((await call(["log"], { localOnly: true })).stdout.toString());
    expect(local).toMatchObject({ GIT_ALLOW_PROTOCOL: "", GIT_NO_LAZY_FETCH: "1" });
    const other = parseEnvironment((await call(["fetch"])).stdout.toString());
    expect(other).not.toHaveProperty("GIT_ALLOW_PROTOCOL");
    expect(other).not.toHaveProperty("GIT_NO_LAZY_FETCH");
  });

  test("the environment Git runs in is built on every call from the environment read", async () => {
    fakeGit(`env`);
    environment = { ...environment, ...configuration, ...leftOver, ...prompting };
    const first = parseEnvironment((await call(["x"])).stdout.toString());
    expect(first).toMatchObject({ ...configuration, ...fixed });
    for (const name of Object.keys(leftOver)) expect(first).not.toHaveProperty(name);
    for (const name of ["SSH_ASKPASS", "LC_ALL", "LANGUAGE"])
      expect(first).not.toHaveProperty(name);
    environment = { ...environment, GIT_AUTHOR_NAME: "Changed" };
    const second = parseEnvironment((await call(["x"])).stdout.toString());
    expect(second.GIT_AUTHOR_NAME).toBe("Changed");
  });

  test("the version is read through the same environment", async () => {
    fakeGit(`:`);
    environment = { ...environment, GIT_TERMINAL_PROMPT: "1" };
    await call(["x"]);
    expect(readFileSync(join(programs, "version-prompt"), "utf8")).toBe("0\n");
  });
});

describe("the command line", () => {
  test("starts with the fixed options on every call, then the command's own", async () => {
    fakeGit(`printf '%s\\n' "$@"`);
    const expected = [
      "--no-pager",
      "--no-optional-locks",
      "--literal-pathspecs",
      "-c",
      "core.fsmonitor=false",
      "-c",
      "color.ui=false",
    ];
    expect(gitOptions).toEqual(expected);
    for (const args of [["status", "--porcelain=v2", "-z"], ["rev-parse"]]) {
      const output = await call(args);
      expect(output.stdout.toString().split("\n").slice(0, -1)).toEqual([...expected, ...args]);
    }
  });

  test("runs without a shell, in the folder it is given", async () => {
    fakeGit(`shift ${optionCount}; printf '%s\\n' "$1" "$2"; pwd -P`);
    const output = await call(["$HOME;touch pwned", "*"]);
    expect(output.stdout.toString()).toBe(`$HOME;touch pwned\n*\n${work}\n`);
    expect(existsSync(join(work, "pwned"))).toBe(false);
  });

  test("gives Git the input it is given as its standard input", async () => {
    fakeGit(`cat`);
    const input = Buffer.from([0, 1, 2, 255, 10, 65]);
    expect((await call(["x"], { input })).stdout).toEqual(input);
  });

  test("closes standard input at once when there is no input", async () => {
    fakeGit(`cat; echo done`);
    expect((await call(["x"])).stdout.toString()).toBe("done\n");
  });

  test("gives a non-zero exit in the output, with what Git wrote", async () => {
    fakeGit(`echo out; echo "fatal: no way" >&2; exit 3`);
    const output = await call(["x"]);
    expect(output).toEqual({
      code: 3,
      stdout: Buffer.from("out\n"),
      cut: false,
      stderr: "fatal: no way\n",
    });
  });

  test("ends the group of a Git that exits, so that nothing it started is left", async () => {
    const childPid = join(programs, "child.pid");
    fakeGit(`sleep 600 >/dev/null 2>&1 </dev/null & echo $! > "$dir/child.pid"`);
    const output = await call(["x"]);
    expect(output.code).toBe(0);
    const pid = await readPid(childPid);
    await vi.waitFor(() => expect(alive(pid)).toBe(false));
  });
});

describe("the time limit", () => {
  test("ends Git and the process it started at the limit, which runs from the start of the request", async () => {
    fakeGit(`sleep 600 & echo $! > "$dir/child.pid"; echo $$ > "$dir/git.pid"; wait`);
    const result = call(["x"], { startedAt: clock.now() - 29_000 });
    const gitPid = await readPid(join(programs, "git.pid"));
    const childPid = await readPid(join(programs, "child.pid"));
    expect(alive(gitPid)).toBe(true);
    expect(alive(childPid)).toBe(true);
    clock.advance(999);
    expect(await outcome(result)).toBe("pending");
    clock.advance(1);
    const error = await failure(result);
    expect(error.code).toBe("timed_out");
    expect(error.message).toBe("Git did not answer within 30 seconds.");
    await vi.waitFor(() => {
      expect(alive(gitPid)).toBe(false);
      expect(alive(childPid)).toBe(false);
    });
  });

  test("starts nothing when the limit has passed before the call", async () => {
    fakeGit(`: > "$dir/ran"`);
    const error = await failure(call(["x"], { startedAt: clock.now() - 30_000 }));
    expect(error.code).toBe("timed_out");
    expect(existsSync(join(programs, "ran"))).toBe(false);
    expect(versionCalls()).toBe(0);
  });

  test("starts nothing when the limit has passed before a call that would wait", async () => {
    fakeGit(hold);
    const running = Array.from({ length: 8 }, (_, index) => call(["hold", String(index + 1)]));
    await vi.waitFor(() => expect(started()).toEqual([1, 2, 3, 4, 5, 6, 7, 8]));
    const error = await failure(call(["hold", "9"], { startedAt: clock.now() - 30_000 }));
    expect(error.code).toBe("timed_out");
    for (let id = 1; id <= 8; id++) release(id);
    await Promise.all(running);
    expect(started()).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
  });

  test("a limit that passes while the version is read ends that reading and starts nothing", async () => {
    fakeGit(`: > "$dir/ran"`);
    writeFileSync(join(programs, "version-hold"), "");
    const result = call(["x"], { timeLimitMs: 5_000 });
    await vi.waitFor(() => expect(versionCalls()).toBe(1));
    clock.advance(5_000);
    const error = await failure(result);
    expect(error.code).toBe("timed_out");
    expect(error.message).toBe("Git did not answer within 5 seconds.");
    expect(existsSync(join(programs, "ran"))).toBe(false);
  });

  test("a reading cut short by a caller's limit is not kept", async () => {
    fakeGit(`echo ok`);
    writeFileSync(join(programs, "version-hold"), "");
    const first = call(["x"], { timeLimitMs: 5_000 });
    await vi.waitFor(() => expect(versionCalls()).toBe(1));
    clock.advance(5_000);
    expect((await failure(first)).code).toBe("timed_out");
    rmSync(join(programs, "version-hold"));
    expect((await call(["x"])).stdout.toString()).toBe("ok\n");
    expect(versionCalls()).toBe(2);
  });

  test("a call that shares a reading cut short by another caller reads again", async () => {
    fakeGit(`echo ok`);
    writeFileSync(join(programs, "version-hold"), "");
    const short = call(["x"], { timeLimitMs: 5_000 });
    const long = call(["x"]);
    await vi.waitFor(() => expect(versionCalls()).toBe(1));
    clock.advance(5_000);
    expect((await failure(short)).code).toBe("timed_out");
    await vi.waitFor(() => expect(versionCalls()).toBe(2));
    writeFileSync(join(programs, "version-go"), "");
    expect((await long).stdout.toString()).toBe("ok\n");
  });
});

describe("the signal", () => {
  const reason = new Error("the search was replaced");

  async function rejection(promise: Promise<unknown>): Promise<unknown> {
    return promise.then(
      () => undefined,
      (error: unknown) => error,
    );
  }

  test("a waiting call leaves the queue, rejects with the reason and never starts its Git", async () => {
    fakeGit(hold);
    const running = Array.from({ length: 8 }, (_, index) => call(["hold", String(index + 1)]));
    await vi.waitFor(() => expect(started()).toEqual([1, 2, 3, 4, 5, 6, 7, 8]));
    const controller = new AbortController();
    const waiting = call(["hold", "9"], { signal: controller.signal });
    const next = call(["hold", "10"]);
    controller.abort(reason);
    expect(await rejection(waiting)).toBe(reason);
    release(1);
    await vi.waitFor(() => expect(started()).toContain(10));
    expect(started()).not.toContain(9);
    for (let id = 2; id <= 10; id++) release(id);
    await Promise.all([...running, next]);
    expect(started()).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 10]);
  });

  test("a running call rejects with the reason and its process group is gone, a grandchild too", async () => {
    fakeGit(`sleep 600 & echo $! > "$dir/child.pid"; echo $$ > "$dir/git.pid"; wait`);
    const controller = new AbortController();
    const result = call(["x"], { signal: controller.signal });
    const gitPid = await readPid(join(programs, "git.pid"));
    const childPid = await readPid(join(programs, "child.pid"));
    expect(await outcome(result)).toBe("pending");
    controller.abort(reason);
    expect(await rejection(result)).toBe(reason);
    await vi.waitFor(() => {
      expect(alive(gitPid)).toBe(false);
      expect(alive(childPid)).toBe(false);
    });
  });

  test("a call whose signal is aborted before it starts nothing, not even the version", async () => {
    fakeGit(`: > "$dir/ran"`);
    const controller = new AbortController();
    controller.abort(reason);
    expect(await rejection(call(["x"], { signal: controller.signal }))).toBe(reason);
    expect(existsSync(join(programs, "ran"))).toBe(false);
    expect(versionCalls()).toBe(0);
  });

  test("a call ended while the version is read starts nothing", async () => {
    fakeGit(`: > "$dir/ran"`);
    writeFileSync(join(programs, "version-hold"), "");
    const controller = new AbortController();
    const result = call(["x"], { signal: controller.signal });
    await vi.waitFor(() => expect(versionCalls()).toBe(1));
    controller.abort(reason);
    expect(await rejection(result)).toBe(reason);
    expect(existsSync(join(programs, "ran"))).toBe(false);
  });

  test("a call that settles leaves no listener on its signal, whether it succeeded or failed", async () => {
    fakeGit(`shift ${optionCount}; [ "$1" = fail ] && sleep 600; echo ok`);
    const succeeded = new AbortController();
    expect((await call(["fine"], { signal: succeeded.signal })).stdout.toString()).toBe("ok\n");
    expect(getEventListeners(succeeded.signal, "abort")).toHaveLength(0);
    const failed = new AbortController();
    const result = call(["fail"], { signal: failed.signal, timeLimitMs: 5_000 });
    await vi.waitFor(() => expect(getEventListeners(failed.signal, "abort")).toHaveLength(1));
    clock.advance(5_000);
    await failure(result);
    expect(getEventListeners(failed.signal, "abort")).toHaveLength(0);
  });

  test("a signal that fires after the time limit did gives timed_out", async () => {
    fakeGit(`echo $$ > "$dir/git.pid"; sleep 600 & wait`);
    const controller = new AbortController();
    const result = call(["x"], { signal: controller.signal, timeLimitMs: 5_000 });
    await readPid(join(programs, "git.pid"));
    clock.advance(5_000);
    controller.abort(reason);
    expect((await failure(result)).code).toBe("timed_out");
  });
});

describe("the output limit", () => {
  const limit = 1_000_003;

  test("cut keeps no more than the limit of 100 MiB and ends Git", async () => {
    fakeGit(`head -c 104857600 /dev/zero; : > "$dir/finished"`);
    const output = await call(["x"], { maxStdout: limit, overflow: "cut" });
    expect(output.cut).toBe(true);
    expect(output.stdout.length).toBe(limit);
    expect(existsSync(join(programs, "finished"))).toBe(false);
  });

  test("fail ends Git and rejects as too large", async () => {
    fakeGit(`head -c 104857600 /dev/zero; : > "$dir/finished"`);
    const error = await failure(call(["x"], { maxStdout: limit, overflow: "fail" }));
    expect(error.code).toBe("too_large");
    expect(error.message).toBe("Git's output passed its limit.");
    expect(existsSync(join(programs, "finished"))).toBe(false);
  });

  test("drop keeps no more than the limit of 100 MiB and lets Git finish with its own code", async () => {
    fakeGit(`head -c 104857600 /dev/zero; : > "$dir/finished"; exit 3`);
    const output = await call(["x"], { maxStdout: limit, overflow: "drop" });
    expect(output).toMatchObject({ code: 3, cut: false });
    expect(output.stdout.length).toBe(limit);
    expect(existsSync(join(programs, "finished"))).toBe(true);
  });

  test("output of exactly the limit is not cut, and one byte more is", async () => {
    fakeGit(`head -c 1000 /dev/zero`);
    const exact = await call(["x"], { maxStdout: 1000, overflow: "cut" });
    expect(exact).toMatchObject({ cut: false, code: 0 });
    expect(exact.stdout.length).toBe(1000);
    const over = await call(["x"], { maxStdout: 999, overflow: "cut" });
    expect(over.cut).toBe(true);
    expect(over.stdout.length).toBe(999);
    const failing = await failure(call(["x"], { maxStdout: 999, overflow: "fail" }));
    expect(failing.code).toBe("too_large");
    const fitting = await call(["x"], { maxStdout: 1000, overflow: "fail" });
    expect(fitting.stdout.length).toBe(1000);
  });
});

describe("standard error", () => {
  test("keeps its last 16 KiB, however it was split into pieces", async () => {
    fakeGit(`i=1; while [ $i -le 20000 ]; do echo $i; i=$((i+1)); done >&2`);
    const all = `${Array.from({ length: 20000 }, (_, index) => index + 1).join("\n")}\n`;
    const output = await call(["x"]);
    expect(output.stderr).toBe(all.slice(-16 * 1024));
  });

  test("keeps all of a standard error shorter than 16 KiB", async () => {
    fakeGit(`echo one >&2; echo two >&2`);
    expect((await call(["x"])).stderr).toBe("one\ntwo\n");
  });

  test("starts at a whole character when 16 KiB cuts one in two", async () => {
    fakeGit(`i=0; while [ $i -lt 7000 ]; do printf '\\342\\202\\254'; i=$((i+1)); done >&2`);
    const output = await call(["x"]);
    expect(output.stderr).toBe("€".repeat(5461));
  });
});

describe("concurrency", () => {
  test("the ninth call waits for one of the first eight to end", async () => {
    fakeGit(hold);
    expect(maxRunningGit).toBe(8);
    const calls = Array.from({ length: 9 }, (_, index) => call(["hold", String(index + 1)]));
    await vi.waitFor(() => expect(started().length).toBeGreaterThanOrEqual(8));
    expect(started()).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    release(1);
    expect((await calls[0]!).code).toBe(0);
    await vi.waitFor(() => expect(started()).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]));
    for (let id = 2; id <= 9; id++) release(id);
    for (const result of await Promise.all(calls)) expect(result.code).toBe(0);
  });

  test("the 65th waiting call gets git_busy at once, and the rest wait for their limit", async () => {
    fakeGit(hold);
    expect(maxWaitingGit).toBe(64);
    const calls = Array.from({ length: 8 + 64 }, (_, index) => call(["hold", String(index + 1)]));
    await vi.waitFor(() => expect(started().length).toBeGreaterThanOrEqual(8));
    const busy = await outcome(call(["hold", "73"]));
    expect(busy).toHaveProperty("error");
    const { error } = busy as { error: MethodError };
    expect(error).toBeInstanceOf(MethodError);
    expect(error.code).toBe("git_busy");
    expect(error.message).toBe(gitBusyMessage);
    expect(gitBusyMessage).toBe(
      "The server is running too many Git commands. Try again in a moment.",
    );
    const failures = calls.map(failure);
    clock.advance(30_000);
    for (const error of await Promise.all(failures)) expect(error.code).toBe("timed_out");
    expect(started()).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
  });

  test("a waiting call whose limit passes starts nothing and leaves the queue", async () => {
    fakeGit(hold);
    const running = Array.from({ length: 8 }, (_, index) => call(["hold", String(index + 1)]));
    await vi.waitFor(() => expect(started()).toEqual([1, 2, 3, 4, 5, 6, 7, 8]));
    const waiting = call(["hold", "9"], { timeLimitMs: 5_000 });
    const next = call(["hold", "10"]);
    clock.advance(5_000);
    const error = await failure(waiting);
    expect(error.code).toBe("timed_out");
    expect(error.message).toBe("Git did not answer within 5 seconds.");
    release(1);
    await vi.waitFor(() => expect(started()).toContain(10));
    expect(started()).not.toContain(9);
    for (let id = 2; id <= 10; id++) release(id);
    await Promise.all([...running, next]);
  });

  test("a waiting call whose limit passed before its timer ran starts nothing when it gets a place", async () => {
    fakeGit(hold);
    const running = Array.from({ length: 8 }, (_, index) => call(["hold", String(index + 1)]));
    await vi.waitFor(() => expect(started()).toEqual([1, 2, 3, 4, 5, 6, 7, 8]));
    const late = call(["hold", "9"]);
    clock.time += 30_000;
    release(1);
    expect((await failure(late)).code).toBe("timed_out");
    for (let id = 2; id <= 8; id++) release(id);
    await Promise.all(running);
    expect(started()).not.toContain(9);
  });

  test("a call that ends hands its place to the first call that waits", async () => {
    fakeGit(hold);
    const running = Array.from({ length: 8 }, (_, index) => call(["hold", String(index + 1)]));
    await vi.waitFor(() => expect(started()).toEqual([1, 2, 3, 4, 5, 6, 7, 8]));
    const first = call(["hold", "9"]);
    const second = call(["hold", "10"]);
    release(3);
    await vi.waitFor(() => expect(started()).toContain(9));
    expect(started()).not.toContain(10);
    for (let id = 1; id <= 10; id++) release(id);
    await Promise.all([...running, first, second]);
  });

  test("a call that fails gives its place back", async () => {
    fakeGit(`shift ${optionCount}; [ "$1" = fail ] && exit 1; echo ok`);
    for (let round = 0; round < maxRunningGit + 2; round++) {
      expect((await call(["fail"])).code).toBe(1);
    }
    expect((await call(["fine"])).stdout.toString()).toBe("ok\n");
  });

  test("separate runners do not share their places", async () => {
    fakeGit(hold);
    const other = gitRunner({ environment: () => Promise.resolve(environment), clock });
    const calls = Array.from({ length: 8 }, (_, index) => call(["hold", String(index + 1)]));
    await vi.waitFor(() => expect(started()).toEqual([1, 2, 3, 4, 5, 6, 7, 8]));
    const separate = other({
      cwd: work,
      args: ["hold", "9"],
      startedAt: clock.now(),
      timeLimitMs: 30_000,
      maxStdout: 1024,
      overflow: "fail",
    });
    await vi.waitFor(() => expect(started()).toContain(9));
    for (let id = 1; id <= 9; id++) release(id);
    await Promise.all([...calls, separate]);
  });
});

describe("Git's version", () => {
  async function unavailable(): Promise<MethodError> {
    const error = await failure(call(["x"]));
    expect(error.code).toBe("git_unavailable");
    return error;
  }

  test("Git missing gives git_unavailable with its message", async () => {
    environment = { PATH: programs };
    expect((await unavailable()).message).toBe(missingGitMessage);
    expect(missingGitMessage).toBe(
      "Git is not installed on this connection, or is not on the PATH the server gives agents.",
    );
  });

  test("Git older than 2.34.0 gives git_unavailable naming the version found", async () => {
    fakeGit(`echo ran >&2`, "git version 2.30.2");
    expect((await unavailable()).message).toBe(
      "Git 2.30.2 is older than 2.34.0, the oldest Whaleshark works with. Update Git on this connection.",
    );
    expect(oldGitMessage([2, 33, 9])).toBe(
      "Git 2.33.9 is older than 2.34.0, the oldest Whaleshark works with. Update Git on this connection.",
    );
  });

  test("2.33.9 is too old and 2.34.0 is not", async () => {
    expect(minimumGitVersion).toEqual([2, 34, 0]);
    fakeGit(`echo ran`, "git version 2.33.9");
    expect((await unavailable()).message).toBe(oldGitMessage([2, 33, 9]));
    clock.advance(60_001);
    fakeGit(`echo ran`, "git version 2.34.0");
    expect((await call(["x"])).stdout.toString()).toBe("ran\n");
  });

  test.each(["git version 2.34.1", "git version 3.0.0", "git version 2.56.1.windows.1"])(
    "%s is new enough",
    async (version) => {
      fakeGit(`echo ran`, version);
      expect((await call(["x"])).stdout.toString()).toBe("ran\n");
    },
  );

  test("a Git that is gone after its version was read gives git_unavailable", async () => {
    fakeGit(`echo ran`);
    await call(["x"]);
    rmSync(join(programs, "git"));
    environment = { PATH: programs };
    expect((await unavailable()).message).toBe(missingGitMessage);
  });

  test("a call in a folder that is gone does not make Git count as missing", async () => {
    fakeGit(`echo ran`);
    await failure(call(["x"], { cwd: join(root, "gone") }));
    expect((await call(["x"])).stdout.toString()).toBe("ran\n");
  });

  test("a version that cannot be read is treated as no Git", async () => {
    fakeGit(`echo ran`, "git version unknown");
    expect((await unavailable()).message).toBe(missingGitMessage);
  });

  test("a version command that fails is treated as no Git", async () => {
    fakeGit(`echo ran`);
    writeFileSync(join(programs, "git"), `#!/bin/sh\necho "git version 2.45.1"\nexit 1\n`);
    chmodSync(join(programs, "git"), 0o755);
    expect((await unavailable()).message).toBe(missingGitMessage);
  });

  test("a reading is reused until it is over 60 seconds old by the clock", async () => {
    fakeGit(`echo ran`);
    await call(["x"]);
    expect(versionCalls()).toBe(1);
    clock.advance(30_000);
    await call(["x"]);
    clock.advance(30_000);
    await call(["x"]);
    expect(versionCalls()).toBe(1);
    clock.advance(1);
    await call(["x"]);
    expect(versionCalls()).toBe(2);
  });

  test("a reading that found no Git is reused too, and read again when old", async () => {
    fakeGit(`echo ran`, "git version unknown");
    await unavailable();
    clock.advance(60_000);
    await unavailable();
    expect(versionCalls()).toBe(1);
    clock.advance(1);
    await unavailable();
    expect(versionCalls()).toBe(2);
  });

  test("calls that overlap share one reading", async () => {
    fakeGit(`echo ran`);
    writeFileSync(join(programs, "version-hold"), "");
    const calls = Array.from({ length: 4 }, () => call(["x"]));
    await vi.waitFor(() => expect(versionCalls()).toBeGreaterThanOrEqual(1));
    writeFileSync(join(programs, "version-go"), "");
    for (const result of await Promise.all(calls)) expect(result.stdout.toString()).toBe("ran\n");
    expect(versionCalls()).toBe(1);
  });
});

describe("gitMessage", () => {
  test("takes the last line that starts with fatal: or error:", () => {
    expect(gitMessage("error: first\nfatal: second\nhint: third\n")).toBe("fatal: second");
    expect(gitMessage("fatal: first\nerror: second\nhint: third\n")).toBe("error: second");
    expect(gitMessage("fatal: first\nfatal: second\nwarning: x\n")).toBe("fatal: second");
  });

  test("else takes the last line that is not empty", () => {
    expect(gitMessage("one\ntwo\n\n  \n")).toBe("two");
    expect(gitMessage("")).toBe("Git failed without giving a reason.");
    expect(gitMessage("\n\n")).toBe("Git failed without giving a reason.");
  });

  test("replaces the credentials of a URL by ***, in both forms", () => {
    const user = gitMessage("fatal: unable to access 'https://ada:secret@example.com/x.git/': 403");
    expect(user).toBe("fatal: unable to access 'https://***@example.com/x.git/': 403");
    expect(gitMessage("fatal: https://ghp_token123@example.com/x.git")).toBe(
      "fatal: https://***@example.com/x.git",
    );
    expect(gitMessage("fatal: ssh://git:pa@ss@host.example/x")).toBe(
      "fatal: ssh://***@host.example/x",
    );
    expect(gitMessage("fatal: see https://example.com/a@b")).toBe(
      "fatal: see https://example.com/a@b",
    );
  });

  test("replaces credentials before it cuts, so that no half of one is left", () => {
    const message = gitMessage(`fatal: ${"x".repeat(477)} https://ada:secret@example.com/x.git`);
    expect(message).not.toContain("ada");
    expect(message).not.toContain("secret");
    expect(message).toContain("https://***@");
  });

  test("cuts a 2,000-character fatal line to 500 characters, counting characters not bytes", () => {
    expect(gitMessage(`fatal: ${"a".repeat(2000)}\n`)).toHaveLength(500);
    const cut = gitMessage(`fatal: ${"😀".repeat(2000)}`);
    expect(Array.from(cut)).toHaveLength(500);
    expect(cut).not.toContain("�");
    expect(gitMessage(`fatal: ${"a".repeat(493)}`)).toHaveLength(500);
  });

  test("removes control characters", () => {
    expect(gitMessage("fatal: a\u0000b\u001b[31mred\u0007\tc\r\n")).toBe("fatal: ab[31mredc");
    expect(gitMessage("fatal: x\u0085y\u007fz")).toBe("fatal: xyz");
  });

  test("replaces each hidden path, whole and wherever it occurs, by the file", () => {
    expect(
      gitMessage("fatal: pathspec 'a/b.txt' did not match, nor 'a/b.txt.orig'", ["a/b.txt"]),
    ).toBe("fatal: pathspec 'the file' did not match, nor 'the file.orig'");
    expect(gitMessage("fatal: bad 'dir/new\nname' here", ["dir/new\nname"])).toBe(
      "fatal: bad 'the file' here",
    );
    expect(gitMessage("fatal: bad 'a/b' and 'a/b/c'", ["a/b", "a/b/c"])).toBe(
      "fatal: bad 'the file' and 'the file'",
    );
    expect(gitMessage("fatal: no 'a$&b'", ["a$&b"])).toBe("fatal: no 'the file'");
  });

  test("replaces each folder, longest first, by the folder", () => {
    expect(
      gitMessage(
        "fatal: detected dubious ownership in repository at '/home/ada/code'",
        ["code"],
        ["/home/ada", "/home/ada/code/sub", "/home/ada/code"],
      ),
    ).toBe("fatal: detected dubious ownership in repository at 'the folder'");
  });

  test("ignores an empty hidden string", () => {
    expect(gitMessage("fatal: abc", [""])).toBe("fatal: abc");
  });

  test("keeps no path in the message of a call that fails", async () => {
    fakeGit(`echo "fatal: pathspec 'secret/name' did not match" >&2; exit 128`);
    const output = await call(["x"]);
    expect(gitMessage(output.stderr, ["secret/name"])).toBe(
      "fatal: pathspec 'the file' did not match",
    );
  });
});

describe("with the real Git", () => {
  function realGit(): string {
    for (const folder of (process.env.PATH ?? "").split(delimiter)) {
      const path = join(folder, "git");
      if (existsSync(path)) return realpathSync(path);
    }
    throw new Error("git is not on the PATH of the test process");
  }

  test("a credential helper that would ask is never run, and the command fails", async () => {
    const home = join(root, "home");
    const bin = join(root, "bin");
    mkdirSync(join(home, ".config"), { recursive: true });
    mkdirSync(bin);
    symlinkSync(realGit(), join(bin, "git"));
    const marker = join(root, "asked");
    const askpass = join(root, "askpass.sh");
    writeFileSync(askpass, `#!/bin/sh\n: > "${marker}"\necho secret\n`);
    chmodSync(askpass, 0o755);
    writeFileSync(join(home, ".gitconfig"), `[core]\n\taskPass = ${askpass}\n`);
    const base = {
      PATH: bin,
      HOME: home,
      XDG_CONFIG_HOME: join(home, ".config"),
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_ASKPASS: askpass,
      SSH_ASKPASS: askpass,
    };
    const input = Buffer.from("protocol=https\nhost=example.com\n\n");

    const control = spawnSync(realGit(), ["credential", "fill"], { input, env: base, cwd: work });
    expect(control.status).toBe(0);
    expect(existsSync(marker)).toBe(true);
    rmSync(marker);

    environment = base;
    const output = await call(["credential", "fill"], { input });
    expect(output.code).not.toBe(0);
    expect(output.stdout.length).toBe(0);
    expect(gitMessage(output.stderr)).toContain("terminal prompts disabled");
    expect(existsSync(marker)).toBe(false);
  });
});

test("only clones restrict transports, record the process and stream bounded UTF-8 alongside the diagnostic tail", async () => {
  environment.GIT_ALLOW_PROTOCOL = "file";
  fakeGit(`
printf '%s' "$GIT_ALLOW_PROTOCOL"
printf '%s' "$$" > "$dir/process"
cat "$dir/text" >&2
`);
  const text = "a".repeat(1363) + "🐋".repeat(20000) + "end";
  writeFileSync(join(programs, "text"), text);
  const pieces: string[] = [];
  const records: number[] = [];
  const result = await call(["clone"], {
    clone: {
      processes: { add: (pid) => records.push(pid), remove: (pid) => records.push(-pid) },
      onStderr: (part) => pieces.push(part),
    },
  });
  const pid = Number(readFileSync(join(programs, "process"), "utf8"));
  expect(records).toEqual([pid, -pid]);
  expect(result.stdout.toString()).toBe("https:ssh");
  expect(pieces.join("")).toBe(text);
  expect(pieces.every((piece) => Buffer.byteLength(piece) <= 4096)).toBe(true);
  expect(result.stderr).toBe("🐋".repeat(4095) + "end");
  expect((await call(["status"])).stdout.toString()).toBe("");
});

test("Git is stopped when a clone process cannot be recorded", async () => {
  fakeGit("exec cat /dev/zero");
  let processId = 0;
  await expect(
    call(["clone"], {
      overflow: "drop",
      clone: {
        processes: {
          add: (pid) => {
            processId = pid;
            throw new Error("cannot write");
          },
          remove: vi.fn(),
        },
        onStderr: vi.fn(),
      },
    }),
  ).rejects.toMatchObject({ code: "failed" });
  expect(processId).toBeGreaterThan(1);
  expect(alive(processId)).toBe(false);
});

test("a move's temporary index belongs only to its Git command", async () => {
  environment.GIT_INDEX_FILE = "inherited";
  fakeGit('printf "%s" "$GIT_INDEX_FILE"');
  const indexFile = join(root, "scratch index");
  const [move, ordinary] = await Promise.all([
    call(["ls-files"], { indexFile, localOnly: true }),
    call(["ls-files"]),
  ]);
  expect(move.stdout.toString()).toBe(indexFile);
  expect(ordinary.stdout.length).toBe(0);
  expect((await call(["ls-files"])).stdout.length).toBe(0);
});
