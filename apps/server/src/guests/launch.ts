import { execFile, spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFileSync, rmSync } from "node:fs";
import type { Readable, Writable } from "node:stream";
import { findProgram, hostModeVariable } from "../terminals/launch.ts";
import { cageEntry, placeProgram, programEntry, readProgram } from "./files.ts";

const managerVariables = ["XDG_RUNTIME_DIR", "DBUS_SESSION_BUS_ADDRESS"];
const commandTimeoutMs = 5000;
const maxWords = 2000;

/**
 * The only calls of the kernel that the program may make. None of them takes another process, makes
 * one or a socket, or changes a file by its path. `execve` and `clone` are what it takes to start.
 * What `readlink`, `fcntl`, `ioctl`, `prctl`, `getsockopt` and memory that runs could do is limited by `cage.ts`.
 */
export const allowedCalls = [
  "read readv pread64 write writev lseek close close_range dup dup2 dup3 pipe pipe2",
  "open openat stat lstat fstat newfstatat fstatat64 statx access faccessat faccessat2",
  "readlink readlinkat getcwd getdents64 fcntl ioctl",
  "epoll_create1 epoll_ctl epoll_wait epoll_pwait epoll_pwait2 eventfd2 poll ppoll",
  "getsockname getsockopt",
  "mmap munmap mprotect mremap madvise brk mseal",
  "futex futex_waitv set_robust_list set_tid_address rseq clone clone3 sched_yield getcpu",
  "sched_getaffinity sched_getparam sched_getscheduler sched_get_priority_min sched_get_priority_max",
  "clock_gettime clock_getres clock_nanosleep nanosleep gettimeofday time restart_syscall",
  "getpid gettid getppid getuid geteuid getgid getegid getrandom uname sysinfo getrlimit",
  "rt_sigaction rt_sigprocmask rt_sigreturn sigaltstack",
  "arch_prctl prctl execve exit exit_group",
].join(" ");

/** Systemd adds these to every list of allowed calls. The first changes the limits of others. */
const takenOut =
  "prlimit64 getpgid getsid get_robust_list membarrier seccomp uprobe uretprobe landlock_create_ruleset landlock_add_rule landlock_restrict_self lsm_get_self_attr lsm_list_modules";

const memoryBytes = 256 * 1024 * 1024;
const maxTasks = 32;

/** The limits of the service in which the program runs. */
export const unitProperties = [
  "NoNewPrivileges=yes",
  "SystemCallArchitectures=native",
  `SystemCallFilter=${allowedCalls}`,
  `SystemCallFilter=~${takenOut}`,
  "SystemCallErrorNumber=EPERM",
  "RestrictNamespaces=yes",
  "RestrictRealtime=yes",
  "RestrictSUIDSGID=yes",
  "LockPersonality=yes",
  "KeyringMode=private",
  `MemoryMax=${memoryBytes}`,
  "MemorySwapMax=0",
  "CPUQuota=100%",
  `TasksMax=${maxTasks}`,
  "LimitCORE=0",
  "LimitFSIZE=0",
];

/** From here on the kernel gives the program no file, no socket and no process, for good. */
const lastLimits = ["--nofile=0:0", "--nproc=0:0", "--fsize=0:0", "--core=0:0"];
const lastLimitNames = ["Max open files", "Max processes", "Max file size", "Max core file size"];

/** What Node is started with, so that it limits itself and then becomes the program. */
export function nodeArgs(node: string, program: string): string[] {
  return [
    "--jitless",
    "--no-warnings",
    "--disable-sigusr1",
    `${program}/${cageEntry}`,
    node,
    "--permission",
    `--allow-fs-read=${program}`,
    "--jitless",
    "--no-addons",
    "--disable-sigusr1",
    "--disallow-code-generation-from-strings",
    "--max-old-space-size=128",
    `${program}/${programEntry}`,
  ];
}

export interface Started {
  stdin: Writable;
  stdout: Readable;
  /** Resolves with what the program or its starter said, once both ended. */
  ended: Promise<string>;
  /** Throws unless `pid` is this program and every limit of its start holds. */
  check(pid: number): Promise<void>;
  /** Sets the last limits, and throws unless they hold. */
  lock(pid: number): Promise<void>;
  /** Ends it for sure. */
  kill(): void;
}

export interface Launcher {
  /** Why no guest program can run on this computer, or undefined. */
  problem(): string | undefined;
  start(): Started;
}

export function follow(
  child: ChildProcess,
  cleanUp: () => void,
): Pick<Started, "stdin" | "stdout" | "ended"> {
  const { stdin, stdout, stderr } = child;
  if (!stdin || !stdout || !stderr) throw new Error("The guest program has no pipes");
  let words = "";
  stderr.on("data", (chunk: Buffer) => {
    words = (words + chunk.toString("utf8")).slice(-maxWords);
  });
  stdin.on("error", () => stdin.destroy());
  const ended = new Promise<string>((resolve) => {
    const end = (text: string) => {
      cleanUp();
      resolve(text);
    };
    child.on("error", (error) => end(error.message));
    child.on("close", (code, signal) => end(words.trim() || `It ended with ${signal ?? code}`));
  });
  return { stdin, stdout, ended };
}

/** A limit that was read and is not what it must be. Any other error says nothing of the limits. */
export class NotKeptIn extends Error {}

function run(program: string, args: readonly string[], env?: NodeJS.ProcessEnv): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(program, args, { timeout: commandTimeoutMs, env }, (error, output) =>
      error ? reject(error) : resolve(output),
    );
  });
}

const words = (text: string) => text.split(/\s+/).filter(Boolean);
const refusedCalls = new Set(words(takenOut));
/** Calls that no version of systemd may have added to the list. */
const forbidden = /socket|connect|kill|ptrace|unlink|rename|sched_set|setrlimit|pidfd|process_/;
/** What the service manager says of each limit of a unit when it is there. */
export type UnitLimits = Readonly<Record<string, (value: string) => boolean>>;
const guestLimits: UnitLimits = {
  SystemCallFilter: (value) => {
    const calls = words(value);
    return (
      calls.includes("read") &&
      !value.startsWith("~") &&
      !calls.some((call) => refusedCalls.has(call) || forbidden.test(call))
    );
  },
  SystemCallErrorNumber: (value) => value === "1",
  SystemCallArchitectures: (value) => value === "native",
  MemoryMax: (value) => value === String(memoryBytes),
  MemorySwapMax: (value) => value === "0",
  TasksMax: (value) => value === String(maxTasks),
  RestrictNamespaces: (value) => value === "yes",
};
/** The first limit that is not as it was asked for, from the output of `systemctl show`. */
export function missingLimit(
  output: string,
  expected: UnitLimits = guestLimits,
): string | undefined {
  const said = new Map(
    output.split("\n").map((line) => {
      const at = line.indexOf("=");
      return [line.slice(0, at), line.slice(at + 1)] as const;
    }),
  );
  return Object.keys(expected).find((name) => !expected[name]?.(said.get(name) ?? ""));
}

export async function lockProcess(prlimit: string, pid: number): Promise<void> {
  await run(prlimit, ["--pid", String(pid), ...lastLimits]);
  const limits = readFileSync(`/proc/${pid}/limits`, "utf8").split("\n");
  for (const name of lastLimitNames) {
    const line = limits.find((each) => each.startsWith(name));
    if (!/^\s+0\s+0\s/.test(line?.slice(name.length) ?? ""))
      throw new NotKeptIn(`The limit "${name}" does not hold`);
  }
}

function killProcess(pid: number | undefined): void {
  if (pid === undefined) return;
  try {
    process.kill(pid, "SIGKILL");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
  }
}

export interface UnitOptions {
  serviceManager: boolean;
  env: NodeJS.ProcessEnv;
  nodePath?: string;
  files?: () => ReadonlyMap<string, string>;
}

/** Why nothing can be started as a service of the user, or undefined. */
export function managerProblem({ serviceManager, env }: UnitOptions): string | undefined {
  if (
    !serviceManager ||
    env[hostModeVariable] === "detached" ||
    !findProgram("systemd-run", env.PATH)
  )
    return "Guest links need systemd, which keeps the page for guests away from everything else on this computer.";
  if (!env.XDG_RUNTIME_DIR && !env.DBUS_SESSION_BUS_ADDRESS)
    return "Guest links need systemd to run for your user. Sign in to this computer once, or run loginctl enable-linger.";
  return undefined;
}

export interface Unit {
  /** The start of its name. */
  name: string;
  folder: string;
  properties: readonly string[];
  limits: UnitLimits;
  command: readonly string[];
  /** Called once it ended. */
  cleanUp: () => void;
}

/** Starts a program as a transient service of the user's service manager, without any variable. */
export function startUnit(env: NodeJS.ProcessEnv, plan: Unit): Omit<Started, "lock"> {
  const systemdRun = findProgram("systemd-run", env.PATH) ?? "";
  const unit = `${plan.name}-${randomBytes(6).toString("hex")}`;
  const args = [
    "--user",
    "--quiet",
    "--collect",
    "--pipe",
    "--wait",
    `--unit=${unit}`,
    `--working-directory=${plan.folder}`,
    ...plan.properties.flatMap((property) => ["-p", property]),
    findProgram("env", env.PATH) ?? "",
    "-i",
    ...plan.command,
  ];
  const known = Object.fromEntries(
    managerVariables.flatMap((name) => (env[name] ? [[name, env[name]]] : [])),
  );
  const systemctl = systemdRun.replace(/systemd-run$/, "systemctl");
  const child = spawn(systemdRun, args, { env: known, stdio: ["pipe", "pipe", "pipe"] });
  let checked: number | undefined;
  const inUnit = (pid: number) =>
    readFileSync(`/proc/${pid}/cgroup`, "utf8")
      .trim()
      .replace(/ \(deleted\)$/, "")
      .endsWith(`/${unit}.service`);
  const shown = ["--user", "show", "-p", Object.keys(plan.limits).join(","), `${unit}.service`];
  return {
    ...follow(child, plan.cleanUp),
    async check(pid) {
      if (!inUnit(pid)) throw new NotKeptIn("The process is not the one that was started");
      checked = pid;
      const status = readFileSync(`/proc/${pid}/status`, "utf8");
      if (!/^NoNewPrivs:\s+1$/m.test(status) || !/^Seccomp:\s+2$/m.test(status))
        throw new NotKeptIn("The limits of its service do not hold");
      const missing = missingLimit(await run(systemctl, shown, known), plan.limits);
      if (missing && inUnit(pid)) throw new NotKeptIn(`The service manager did not set ${missing}`);
      if (missing) throw new Error("The service ended while its limits were read");
    },
    kill() {
      child.stdin?.destroy();
      child.kill("SIGKILL");
      let still = false;
      try {
        still = checked !== undefined && inUnit(checked);
      } catch {
        return;
      }
      if (still) killProcess(checked);
      else if (checked === undefined)
        execFile(
          systemctl,
          ["--user", "kill", "--signal=SIGKILL", `${unit}.service`],
          { env: known, timeout: commandTimeoutMs },
          () => {},
        );
    },
  };
}

/** Starts the program for guests. */
export function unitLauncher(options: UnitOptions): Launcher {
  const { env } = options;
  return {
    problem() {
      const problem = managerProblem(options);
      if (problem) return problem;
      if (!findProgram("prlimit", env.PATH) || !findProgram("env", env.PATH))
        return "Guest links need the program prlimit, which keeps the page for guests away from everything else on this computer. Install the package util-linux.";
      return undefined;
    },
    start() {
      const folder = placeProgram((options.files ?? readProgram)());
      const node = options.nodePath ?? process.execPath;
      return {
        ...startUnit(env, {
          name: "whaleshark-guest",
          folder: folder.empty,
          properties: unitProperties,
          limits: guestLimits,
          command: [node, ...nodeArgs(node, folder.program)],
          cleanUp: () => rmSync(folder.path, { recursive: true, force: true }),
        }),
        lock: (pid) => lockProcess(findProgram("prlimit", env.PATH) ?? "", pid),
      };
    },
  };
}
