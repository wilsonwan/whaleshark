import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, onTestFinished, test, vi } from "vite-plus/test";
import { MemoryProcesses, TestClock } from "../test-sessions.ts";
import { memoryReason, runCheck } from "./check.ts";
import { scopeFolder, systemdVersion } from "./scope.ts";

vi.mock("node:child_process", async (importOriginal) => {
  const api = await importOriginal<typeof import("node:child_process")>();
  return { ...api, spawn: vi.fn(api.spawn) };
});

const bash = ["bash", "--norc", "-p"];

interface StandIn {
  version?: string;
  /** What `systemd-run` does in place of starting the command. */
  instead?: string;
  /** What `systemctl show` prints, one answer for each call, the last one again and again. */
  shows?: string[];
}

function setup({ version = "259 (259.9)", instead, shows = ["ActiveState=inactive"] }: StandIn) {
  const folder = mkdtempSync(join(tmpdir(), "ws-scope-"));
  onTestFinished(() => rmSync(folder, { recursive: true, force: true }));
  const program = (name: string, text: string) => {
    writeFileSync(join(folder, name), `#!/bin/sh\n${text}`);
    chmodSync(join(folder, name), 0o755);
  };
  program(
    "systemd-run",
    `if [ "$1" = --version ]; then echo "systemd ${version}"; exit; fi
printf '%s\\0' "$@" >> "${folder}/args"
${instead ?? ""}
while :; do case $1 in --*) shift;; -p) shift 2;; *) break;; esac; done
INVOCATION_ID=scope exec "$@"
`,
  );
  shows.forEach((text, index) => writeFileSync(join(folder, `show-${index}`), text));
  program(
    "systemctl",
    `echo "$*" >> "${folder}/calls"
[ "$2" = show ] || exit 0
cat "${folder}/show-0"
[ ! -e "${folder}/show-1" ] || mv "${folder}/show-1" "${folder}/show-0"
`,
  );
  const lines: string[] = [];
  const read = (name: string) =>
    existsSync(join(folder, name)) ? readFileSync(join(folder, name), "utf8") : "";
  const clock = new TestClock();
  const processes = new MemoryProcesses();
  return {
    folder,
    processes,
    lines,
    clock,
    args: () => read("args").split("\0").slice(0, -1),
    calls: () => read("calls").split("\n").slice(0, -1),
    runs: () => read("runs").split("\n").slice(0, -1),
    check: (script: string, env: Record<string, string> = {}, shell = "/bin/sh") =>
      runCheck({
        processes,
        script,
        clock,
        signal: new AbortController().signal,
        prepare: async () => ({ shell, cwd: folder, env: { PATH: process.env.PATH!, ...env } }),
        scrub: (text) => text.replaceAll("secret", "[hidden]"),
        scope: {
          systemdRun: join(folder, "systemd-run"),
          env: { PATH: process.env.PATH, XDG_RUNTIME_DIR: "/run/user/7" },
        },
        log: (line) => lines.push(line),
      }),
  };
}

test("a script runs through systemd-run in a scope with its limits", async () => {
  const { check, args, lines } = setup({});
  expect(await check("echo $$; echo two")).toMatchObject({
    kind: "work",
    output: expect.stringMatching(/^\d+\ntwo\n$/),
  });
  const all = args();
  expect(all.slice(0, 4)).toEqual(["--user", "--scope", "--quiet", "--expand-environment=no"]);
  expect(all[4]).toMatch(/^--unit=whaleshark-script-[0-9a-f]{16}$/);
  expect(all.slice(5, 12)).toEqual([
    "--description=Script of a Whaleshark automation",
    "-p",
    "MemoryMax=50%",
    "-p",
    "MemorySwapMax=0",
    "-p",
    "RuntimeMaxSec=90",
  ]);
  expect(all[12]).toMatch(new RegExp(`/${bash[0]}$`));
  expect(all.slice(13, 16)).toEqual([...bash.slice(1), "-c"]);
  expect(all.slice(17)).toEqual(["/bin/sh", "echo $$; echo two", ""]);
  expect(lines).toEqual([]);
});

test.each([
  ["253.5-1", false],
  ["254 (254.1)", true],
  ["unknown", true],
])("systemd %s is told not to expand: %s", async (version, told) => {
  const { check, args } = setup({ version });
  await check("exit 0");
  expect(args().includes("--expand-environment=no")).toBe(told);
});

test("the script sees its own environment and no pipe of the server's", async () => {
  const script = "env | grep -E '^(INVOCATION|XDG|DBUS)'; [ ! -e /proc/$$/fd/3 ] && echo closed";
  const { check } = setup({});
  expect(await check(script)).toMatchObject({ output: "closed\n" });
  const own = { INVOCATION_ID: "mine", XDG_RUNTIME_DIR: "/run/mine" };
  const { output } = (await check(script, own)) as { output: string };
  expect(output.split("\n").sort()).toEqual([
    "",
    "INVOCATION_ID=mine",
    "XDG_RUNTIME_DIR=/run/mine",
    "closed",
  ]);
});

test.each([
  ["exits with 1", 'echo "Failed to connect: secret" >&2; exit 1', "Failed to connect: [hidden]"],
  ["exits with 0", "exit 0", "exit code 0"],
  ["is killed", "kill -KILL $$", "signal SIGKILL"],
])("when systemd-run %s, the script runs once, the plain way", async (_, instead, problem) => {
  const { check, runs, lines, calls } = setup({ instead });
  expect(await check("echo ran >> runs; echo work >&2; exit 3")).toMatchObject({
    kind: "failed",
    checkExit: 3,
    reason: "exit code 3: work",
  });
  expect(runs()).toEqual(["ran"]);
  expect(lines).toEqual([
    `the script runs without a scope of its own, which could not start: ${problem}`,
  ]);
  expect(calls()).toEqual([]);
});

test("a systemd-run that is not there leaves the script to run once, the plain way", async () => {
  const { check, folder, runs, lines } = setup({});
  rmSync(join(folder, "systemd-run"));
  expect(await check("echo ran >> runs; exit 1")).toMatchObject({ kind: "no-work" });
  expect(runs()).toEqual(["ran"]);
  expect(lines).toHaveLength(1);
});

test("a report that cannot be read fails the run and starts nothing again", async () => {
  const { check, runs, lines } = setup({ instead: "echo ran >> runs; exec sleep 60" });
  const starts = vi.mocked(spawn);
  starts.mockClear();
  const result = check("echo again >> runs");
  await expect.poll(runs).toEqual(["ran"]);
  const child = starts.mock.results[0]!.value as ReturnType<typeof spawn>;
  child.stdio[3]!.destroy(new Error("read"));
  child.kill("SIGKILL");
  expect(await result).toMatchObject({
    kind: "failed",
    reason: "could not read whether the script started",
  });
  expect(runs()).toEqual(["ran"]);
  expect(lines).toEqual([]);
});

test("a shell that is not there is reported as without a scope", async () => {
  const { check } = setup({});
  expect(await check("exit 0", {}, "/nonexistent/shell")).toMatchObject({
    kind: "failed",
    reason: "the check shell could not start",
  });
});

test("a script that times out before systemd-run answers is never started", async () => {
  const { check, runs, clock, folder, lines, processes } = setup({
    instead: "echo > waits; exec sleep 60",
  });
  const result = check("echo ran >> runs");
  await expect.poll(() => existsSync(join(folder, "waits"))).toBe(true);
  expect(processes.pids.size).toBe(1);
  clock.advance(60_000);
  expect(processes.pids.size).toBe(0);
  expect(await result).toMatchObject({
    kind: "failed",
    reason: "the check timed out after 60 seconds",
  });
  expect(runs()).toEqual([]);
  expect(lines).toEqual([]);
});

test.each([
  [0, "work"],
  [1, "no-work"],
  [2, "failed"],
])("exit %i in a scope means %s, and the script runs once", async (code, kind) => {
  const { check, runs, lines } = setup({});
  expect(await check(`echo ran >> runs; exit ${code}`)).toMatchObject({ kind, checkExit: code });
  expect(runs()).toEqual(["ran"]);
  expect(lines).toEqual([]);
});

const forMemory = ["ActiveState=active\nResult=success\n", "ActiveState=failed\nResult=oom-kill\n"];

test.each([
  ["kill -TERM $$", { kind: "failed", checkExit: "SIGTERM", reason: memoryReason }],
  ["exit 1", { kind: "failed", checkExit: 1, reason: memoryReason }],
  ["exit 0", { kind: "work" }],
])("after a kill for memory, %s gives %j, and the scope is forgotten", async (script, expected) => {
  const { check, calls, args } = setup({ shows: forMemory });
  expect(await check(script)).toMatchObject(expected);
  const unit = `${args()[4]!.slice("--unit=".length)}.scope`;
  const show = `--user show --property=ActiveState,Result ${unit}`;
  expect(calls()).toEqual([show, show, `--user reset-failed ${unit}`]);
});

test("a scope that failed for another reason keeps the script's own", async () => {
  const { check, calls } = setup({ shows: ["ActiveState=failed\nResult=timeout\n"] });
  expect(await check("exit 5")).toMatchObject({ reason: "exit code 5" });
  expect(calls().at(-1)).toMatch(/reset-failed/);
});

test("only the control group of the script's own scope is used", () => {
  const unit = "whaleshark-script-ab";
  expect(scopeFolder(`0::/user.slice/app.slice/${unit}.scope`, unit)).toBe(
    `/sys/fs/cgroup/user.slice/app.slice/${unit}.scope`,
  );
  for (const line of [
    "0::/user.slice/app.slice/whaleshark-server.service",
    `0::/../${unit}.scope`,
    `0::/user.slice/x${unit}.scope`,
    `1:memory:/user.slice/${unit}.scope`,
    "",
  ])
    expect(scopeFolder(line, unit)).toBeUndefined();
});

test("the version is the first number systemd-run gives", () => {
  expect(systemdVersion("systemd 262 (262.2-1.fc45)\n+PAM")).toBe(262);
  expect(systemdVersion("something else")).toBeUndefined();
});
