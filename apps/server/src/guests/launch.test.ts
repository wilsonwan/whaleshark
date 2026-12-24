import { execFileSync, spawn, spawnSync, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { chmodSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { userInfo } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vite-plus/test";
import { findProgram } from "../terminals/launch.ts";
import { cageEntry, placeProgram, readProgram, type ProgramFolder } from "./files.ts";
import { allowedCalls, missingLimit, unitProperties } from "./launch.ts";

const good = {
  MemoryMax: "268435456",
  MemorySwapMax: "0",
  TasksMax: "32",
  RestrictNamespaces: "yes",
  SystemCallFilter: `pause ${allowedCalls}`,
  SystemCallArchitectures: "native",
  SystemCallErrorNumber: "1",
};
const output = (changes: object = {}) =>
  Object.entries({ ...good, ...changes })
    .map(([name, value]) => `${name}=${String(value)}\n`)
    .join("");

test("a unit is taken only when its manager says that it set every limit", () => {
  expect(missingLimit(output())).toBeUndefined();
  for (const [name, value] of [
    ["SystemCallFilter", ""],
    ["SystemCallFilter", "~ptrace kill"],
    ["SystemCallFilter", `${allowedCalls} prlimit64`],
    ["SystemCallFilter", `${allowedCalls} sched_setscheduler`],
    ["SystemCallFilter", `${allowedCalls} kill`],
    ["MemoryMax", "infinity"],
    ["TasksMax", "4915"],
    ["SystemCallErrorNumber", "0"],
    ["SystemCallArchitectures", ""],
    ["RestrictNamespaces", "no"],
  ] as const)
    expect(missingLimit(output({ [name]: value }))).toBe(name);
  expect(missingLimit("")).toBeDefined();
});

let folder: ProgramFolder;
let other: ChildProcess;
beforeEach(async () => {
  folder = placeProgram(readProgram());
  other = spawn("sleep", ["60"], { stdio: "ignore" });
  await once(other, "spawn");
});
afterEach(() => {
  other.kill("SIGKILL");
  rmSync(folder.path, { recursive: true, force: true });
});
const node = (script: string) => [process.execPath, "--jitless", "--eval", script];
const cage = () => ["--jitless", "--no-warnings", join(folder.program, cageEntry)];

const perl = findProgram("perl", process.env.PATH);
test.skipIf(!perl)("the program can name nobody else as the owner of what it holds", () => {
  const script = `
    use Socket; socketpair(my $a, my $b, AF_UNIX, SOCK_STREAM, 0) or die;
    my $pid = pack("i", ${other.pid});
    print defined(fcntl($a, 8, ${other.pid})) ? "set " : "refused ";
    print defined(ioctl($a, 0x8901, $pid)) ? "set " : "refused ";
    print defined(ioctl($a, 0x8902, $pid)) ? "set " : "refused ";
    print defined(fcntl($a, 3, 0)) ? "reads" : "cannot read";`;
  const free = spawnSync(perl as string, ["-e", script], { encoding: "utf8" });
  expect(free.stdout).toBe("set set set reads");
  const kept = spawnSync(process.execPath, [...cage(), perl as string, "-e", script], {
    encoding: "utf8",
  });
  expect(kept.stdout).toBe("refused refused refused reads");
});

test("the first step refuses to go on with a wrong number for any call", () => {
  const start = () =>
    spawnSync(process.execPath, [...cage(), ...node('console.log("on")')], { encoding: "utf8" });
  expect(start().stdout).toBe("on\n");
  const path = join(folder.program, cageEntry);
  const text = readFileSync(path, "utf8");
  chmodSync(path, 0o600);
  for (const [name, from, to] of [
    ...["fcntl", "ioctl", "prctl", "getsockopt", "mprotect", "mmap"].map(
      (each) => [each, new RegExp(`\\b${each}: \\d+`, "g"), `${each}: 9999`] as const,
    ),
    ["readlink", /links: \[\d+/g, "links: [9999"],
  ] as const) {
    const wrong = text.replaceAll(from, to);
    expect(wrong).not.toBe(text);
    writeFileSync(path, wrong);
    const { stdout, stderr } = start();
    expect({ name, stdout }).toEqual({ name, stdout: "" });
    expect(stderr).toContain(`${name} is open`);
  }
});

const bus = `/run/user/${userInfo().uid}/bus`;
const systemdRun = findProgram("systemd-run", process.env.PATH);
describe.skipIf(!systemdRun || !existsSync(bus))("under the service manager", () => {
  const run = (...command: string[]) =>
    spawnSync(
      systemdRun as string,
      [
        "--user",
        "--quiet",
        "--collect",
        "--pipe",
        "--wait",
        ...unitProperties.flatMap((property) => ["-p", property]),
        ...command,
      ],
      {
        encoding: "utf8",
        env: { XDG_RUNTIME_DIR: `/run/user/${userInfo().uid}` },
        timeout: 20_000,
      },
    );

  test("a program with the limits of a guest program changes no other process and learns no folder of one", () => {
    const pid = String(other.pid);
    const seen = () => [
      readFileSync(`/proc/${pid}/limits`, "utf8"),
      readFileSync(`/proc/${pid}/stat`, "utf8").split(" ").slice(17, 19),
      execFileSync("taskset", ["-p", pid], { encoding: "utf8" }),
      execFileSync("chrt", ["-p", pid], { encoding: "utf8" }),
      execFileSync("ionice", ["-p", pid], { encoding: "utf8" }),
    ];
    const before = seen();
    for (const [name, ...args] of [
      ["prlimit", "--pid", pid, "--nofile=5:5"],
      ["renice", "-n", "5", "-p", pid],
      ["taskset", "-p", "1", pid],
      ["chrt", "--idle", "-p", "0", pid],
      ["ionice", "-c", "3", "-p", pid],
      ["kill", "-KILL", pid],
    ] as const) {
      const path = findProgram(name, process.env.PATH) as string;
      for (const command of [
        [path, ...args],
        [process.execPath, ...cage(), path, ...args],
      ])
        expect({ name, failed: run(...command).status !== 0 }).toEqual({ name, failed: true });
    }
    const link = node(`
      try { console.log(fs.readlinkSync("/proc/${pid}/cwd")); }
      catch (error) { console.log(error.code); }`);
    expect(run(...link).stdout).toBe(`${process.cwd()}\n`);
    expect(run(process.execPath, ...cage(), ...link).stdout).toBe("EPERM\n");
    expect(seen()).toEqual(before);
    expect(other.exitCode ?? other.signalCode).toBeNull();
  }, 60_000);
});
