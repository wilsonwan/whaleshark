import { spawn, type ChildProcess } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import { join } from "node:path";

// A stand-in for `ssh`, run by node directly. It is written for tests and the smoke check; see
// stand-in.ts. Its first argument is the folder it keeps its script and its record in.
const [folder = "", ...args] = process.argv.slice(2);

interface Script {
  version?: string;
  config?: string;
  stderr?: string;
  stdout?: string;
  exit?: number;
  hang?: boolean;
  ignoreTerm?: boolean;
  home?: string;
  env?: Record<string, string | null>;
  queriesHang?: boolean;
}

function readScript(): Script {
  try {
    return JSON.parse(readFileSync(join(folder, "script.json"), "utf8")) as Script;
  } catch {
    return {};
  }
}

/** The kernel's view of this process: its group, session and controlling terminal. */
function processFacts() {
  try {
    const stat = readFileSync("/proc/self/stat", "utf8");
    const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
    return {
      ppid: Number(fields[1]),
      pgrp: Number(fields[2]),
      session: Number(fields[3]),
      ttyNr: Number(fields[4]),
    };
  } catch {
    return undefined;
  }
}

const script = readScript();
const afterDashes = args.indexOf("--");
const host = afterDashes < 0 ? undefined : args[afterDashes + 1];
const command = afterDashes < 0 ? undefined : args[afterDashes + 2];
const option = (flag: string) => {
  const at = args.indexOf(flag);
  return at < 0 ? undefined : args[at + 1];
};
const kept = ["SSH_ASKPASS", "SSH_ASKPASS_REQUIRE", "DISPLAY", "SSH_AUTH_SOCK", "XDG_RUNTIME_DIR"];
appendFileSync(
  join(folder, "calls.jsonl"),
  JSON.stringify({
    args,
    pid: process.pid,
    env: Object.fromEntries(kept.map((name) => [name, process.env[name] ?? null])),
    ...processFacts(),
  }) + "\n",
);

function finish(code: number): never {
  // Output is flushed before the process ends.
  process.stdout.write("", () => process.stderr.write("", () => process.exit(code)));
  return undefined as never;
}

if (script.queriesHang && (args.includes("-V") || args.includes("-G"))) {
  setInterval(() => {}, 1 << 30);
} else if (args.includes("-V")) {
  process.stderr.write(script.version ?? "OpenSSH_9.9p1, OpenSSL 3.4.0 11 Feb 2025\n");
  finish(0);
} else if (args.includes("-G")) {
  process.stdout.write(
    script.config ??
      `user ${option("-l") ?? "tester"}\nhostname ${host}\nport ${option("-p") ?? "22"}\nidentityfile ~/.ssh/id_ed25519\n`,
  );
  finish(0);
} else {
  if (script.stderr) process.stderr.write(script.stderr);
  if (script.stdout) process.stdout.write(script.stdout);
  let remote: ChildProcess | undefined;
  process.on("SIGTERM", () => {
    if (script.ignoreTerm) return;
    if (remote) remote.kill("SIGTERM");
    else process.exit(143);
  });
  appendFileSync(join(folder, "ready.jsonl"), `${process.pid}\n`);
  if (script.exit !== undefined) finish(script.exit);
  else if (script.hang) setInterval(() => {}, 1 << 30);
  else if (command !== undefined) {
    const env = { ...process.env };
    if (script.home) env.HOME = script.home;
    delete env.XDG_DATA_HOME;
    for (const [name, value] of Object.entries(script.env ?? {})) {
      if (value === null) delete env[name];
      else env[name] = value;
    }
    remote = spawn("sh", ["-c", command], { stdio: "inherit", env });
    remote.once("exit", (code) => finish(code ?? 255));
  } else finish(255);
}
