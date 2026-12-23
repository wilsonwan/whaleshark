import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { ServiceManager, type ServiceContext } from "../apps/server/src/service.ts";
import { unitText } from "../apps/server/src/unit.ts";

/** Stands in for the server: starts one child that uses memory without end, and stays. */
const standIn = `
import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
const hog = "const held = []; setInterval(() => held.push(Buffer.alloc(16 * 1024 * 1024, 1)), 5)";
const ended = new URL("./ended", import.meta.url);
spawn(process.execPath, ["--eval", hog]).once("exit", (code, signal) =>
  writeFileSync(ended, String(signal ?? code)),
);
setInterval(() => {}, 60000);
`;

const smallLimit = "MemoryMax=256M\nMemorySwapMax=0\n";
const settleMs = 2000;

/**
 * Runs the unit's text under names of its own, with a small memory limit, and has the kernel kill
 * a child for memory. Throws unless the main process stays, and unless it is lost with systemd's
 * default instead, which shows that the kill was one that matters. It removes what it made.
 */
export async function checkMemoryKill(
  context: ServiceContext,
  log: (line: string) => void,
): Promise<void> {
  const manager = new ServiceManager(context);
  const problem = manager.unreachable();
  if (problem !== undefined) throw new Error(`No user service manager: ${problem}`);

  const kept = await killOneChild(context, manager, "");
  if (!kept.survived) throw new Error("The service lost its main process");
  log("- the main process stayed when a child was killed for memory");
  const lost = await killOneChild(context, manager, "OOMPolicy=stop\n");
  if (lost.survived) throw new Error("The service also stayed with systemd's default");
  log("- with systemd's default the same kill ended the service");
}

async function killOneChild(
  context: ServiceContext,
  manager: ServiceManager,
  override: string,
): Promise<{ survived: boolean }> {
  const systemctl = (...args: string[]) => {
    const result = manager.systemctl(...args);
    if (!result.ok) throw new Error(`systemctl --user ${args.join(" ")} failed: ${result.problem}`);
    return result.stdout.trim();
  };
  const name = `whaleshark-check-${randomBytes(6).toString("hex")}.service`;
  const units = join(
    context.env.XDG_RUNTIME_DIR ?? join(context.runtimeBase, String(context.uid)),
    "systemd",
    "user",
  );
  const unitFile = join(units, name);
  const dropIns = `${unitFile}.d`;
  const folder = mkdtempSync(join(tmpdir(), "ws-memory-kill-"));
  const mainPid = () => systemctl("show", "--property=MainPID", "--value", name);
  try {
    const entryPath = join(folder, "server.mjs");
    const ended = join(folder, "ended");
    writeFileSync(entryPath, standIn);
    mkdirSync(dropIns, { recursive: true });
    writeFileSync(unitFile, unitText({ nodePath: context.nodePath, entryPath }));
    writeFileSync(join(dropIns, "limit.conf"), `[Service]\n${smallLimit}${override}`);
    systemctl("daemon-reload");
    systemctl("start", name);
    const started = mainPid();
    const deadline = Date.now() + 30_000;
    while (!existsSync(ended) && mainPid() === started) {
      if (Date.now() > deadline) throw new Error("No process was killed within 30 seconds");
      await sleep(50);
    }
    await sleep(settleMs);
    const survived = mainPid() === started;
    if (survived && readFileSync(ended, "utf8") !== "SIGKILL") {
      throw new Error(`The child ended with ${readFileSync(ended, "utf8")}, not SIGKILL`);
    }
    return { survived };
  } finally {
    manager.systemctl("stop", name);
    rmSync(unitFile, { force: true });
    rmSync(dropIns, { recursive: true, force: true });
    rmSync(folder, { recursive: true, force: true });
    manager.systemctl("daemon-reload");
    manager.systemctl("reset-failed", name);
  }
}
