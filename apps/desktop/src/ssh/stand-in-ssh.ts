import { createHash } from "node:crypto";
import type { StandInScript } from "./stand-in.ts";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import { join } from "node:path";

const [folder = "", ...args] = process.argv.slice(2);

function readScript(): StandInScript {
  try {
    return JSON.parse(readFileSync(join(folder, "script.json"), "utf8")) as StandInScript;
  } catch {
    return {};
  }
}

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
const kept = [
  "SSH_ASKPASS_PROMPT",
  "WAYLAND_DISPLAY",
  "WHALESHARK_ASKPASS_SOCKET",
  "SSH_ASKPASS",
  "SSH_ASKPASS_REQUIRE",
  "DISPLAY",
  "SSH_AUTH_SOCK",
  "XDG_RUNTIME_DIR",
];
appendFileSync(
  join(folder, "calls.jsonl"),
  JSON.stringify({
    args,
    pid: process.pid,
    hasToken: process.env.WHALESHARK_ASKPASS_TOKEN !== undefined,
    env: Object.fromEntries(kept.map((name) => [name, process.env[name] ?? null])),
    ...processFacts(),
  }) + "\n",
);

function finish(code: number): never {
  // `process.exit` can drop output still queued for a pipe.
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
  let remote: ChildProcess | undefined;
  process.on("SIGTERM", () => {
    if (script.ignoreTerm) return;
    if (remote) remote.kill("SIGTERM");
    else process.exit(143);
  });
  for (const question of script.questions ?? []) {
    const program = process.env.SSH_ASKPASS;
    if (!program) process.exit(126);
    const reply = spawnSync(program, [question.prompt], {
      env: { ...process.env, SSH_ASKPASS_PROMPT: question.kind },
      stdio: ["ignore", "pipe", "pipe"],
    });
    const correct =
      reply.stderr.length === 0 &&
      (question.expectedHash === undefined
        ? reply.status === 1 && reply.stdout.length === 0
        : reply.status === 0 &&
          createHash("sha256").update(reply.stdout).digest("hex") === question.expectedHash);
    appendFileSync(
      join(folder, "answers.jsonl"),
      JSON.stringify({ correct, status: reply.status }) + "\n",
    );
    if (!correct) process.exit(125);
  }
  if (script.stderr) process.stderr.write(script.stderr);
  if (script.stdout) process.stdout.write(script.stdout);
  appendFileSync(join(folder, "ready.jsonl"), `${process.pid}\n`);
  if (script.exit !== undefined) finish(script.exit);
  else if (script.hang) setInterval(() => {}, 1 << 30);
  else if (command === "sh -s" && script.setup !== "script") {
    if (script.setup !== "smoke") finish(255);
    else {
      process.stdout.write(
        "WHALESHARK-SETUP\nos=Linux\narch=x86_64\nlibc=glibc 2.36\nsystemd=yes\nlinger=yes\nfetch=curl\npackages=apt\ntools=sha256sum tar gzip\nfree=999999\ncurrent=0.0.1\nservice=yes\nupdate=none\nresult=none\n",
      );
      finish(0);
    }
  } else if (command !== undefined) {
    const env: NodeJS.ProcessEnv = command === "sh -s" ? {} : { ...process.env };
    if (script.home) env.HOME = script.home;
    delete env.XDG_DATA_HOME;
    for (const [name, value] of Object.entries(script.env ?? {})) {
      if (value === null) delete env[name];
      else env[name] = value;
    }
    remote = spawn("sh", command === "sh -s" ? ["-s"] : ["-c", command], { stdio: "inherit", env });
    remote.once("exit", (code) => finish(code ?? 255));
  } else finish(255);
}
