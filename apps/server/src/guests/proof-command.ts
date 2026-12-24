import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { homedir, release } from "node:os";
import { exitCode } from "../exit.ts";
import { systemSessionClock } from "../timeline.ts";
import { Host, unproven } from "./host.ts";
import { unitLauncher } from "./launch.ts";
import { tries, type Proof, type Try } from "./program/wire.ts";

const names: Readonly<Record<Try, string>> = {
  read: "read /etc/passwd",
  list: "list the home folder",
  write: "write a file",
  run: "start a process",
  connect: "open a connection",
  own: "read its own file",
};

function readLine(path: string): string {
  try {
    return readFileSync(path, "utf8").split("\0")[0]?.trim() || "nothing";
  } catch {
    return "unknown";
  }
}

function systemdLine(): string {
  try {
    return execFileSync("systemd-run", ["--version"], { encoding: "utf8" }).split("\n")[0] ?? "";
  } catch {
    return "no systemd";
  }
}

/** Starts the program as the server does, says what it could reach, and serves its page once. */
export async function runGuestProof(): Promise<void> {
  const say = (text: string) => void process.stdout.write(`${text}\n`);
  const proofs: Proof[] = [];
  const host = new Host({
    launcher: unitLauncher({ serviceManager: true, env: process.env }),
    clock: systemSessionClock,
    log: say,
    home: homedir(),
    port: () => 0,
    listening: () => {},
    up: () => {},
    answered: () => {},
    changed: () => {},
    proved(proof, isLocked, pid) {
      proofs.push(proof);
      if (isLocked) return;
      const status = readFileSync(`/proc/${pid}/status`, "utf8");
      say(`Process: ${status.match(/(?:NoNewPrivs|Seccomp|Threads):\s+\d+/g)?.join(", ")}`);
      say(`AppArmor profile: ${readLine(`/proc/${pid}/attr/current`)}`);
    },
  });
  say(`System: Linux ${release()}, ${process.arch}, ${systemdLine()}, Node ${process.version}`);
  say(`AppArmor: ${readLine("/sys/module/apparmor/parameters/enabled")}`);
  const problem = await host.ready();
  const [first, last] = proofs;
  for (const name of tries)
    say(
      `Could it ${names[name]}? ${first?.[name] ?? "-"}, after the last limits ${last?.[name] ?? "-"}`,
    );
  let served = false;
  if (!problem) {
    const page = await fetch(`http://127.0.0.1:${host.port}/`);
    served = page.ok && (await page.text()).includes("You are watching.");
    say(`Serves its page: ${served ? "yes" : `no, ${page.status}`}`);
  }
  host.end();
  const holds = !problem && served && first && last && !unproven(last, true).length;
  say(
    holds
      ? "PASS: guests can be served here, and the program is kept in."
      : `FAIL: ${problem ?? "see above"}`,
  );
  process.exitCode = holds ? 0 : exitCode.failed;
}
