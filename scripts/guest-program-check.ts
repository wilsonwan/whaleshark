import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { userInfo } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { readProgram } from "../apps/server/src/guests/files.ts";
import { Host } from "../apps/server/src/guests/host.ts";
import { plainLauncher } from "../apps/server/src/guests/test-launcher.ts";
import { systemSessionClock } from "../apps/server/src/timeline.ts";

const proofMs = 60_000;

/** Where this user's service manager answers, or undefined where there is none. */
function managerFolder(): string | undefined {
  const folder = `/run/user/${userInfo().uid}`;
  return existsSync(join(folder, "bus")) ? folder : undefined;
}

/** Runs the proof of the built server, and gives what it printed. Throws unless it passes. */
function runProof(bundle: string, env: NodeJS.ProcessEnv): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      join(bundle, "node"),
      ["--disable-sigusr1", join(bundle, "lib", "main.js"), "guest-proof"],
      { env, timeout: proofMs },
      (error, stdout, stderr) =>
        error
          ? reject(new Error(`The proof of the guest program failed: ${stdout}${stderr}`))
          : resolve(stdout.trim()),
    );
  });
}

/** Proves and serves the built program with every limit but those of a service manager. */
async function serveOnce(bundle: string, home: string): Promise<void> {
  const files = () => readProgram(pathToFileURL(join(bundle, "lib", "main.js")).href);
  const host = new Host({
    launcher: plainLauncher(files, join(bundle, "node")),
    clock: systemSessionClock,
    log: () => {},
    home,
    port: () => 0,
    listening: () => {},
    up: () => {},
    answered: () => {},
    changed: () => {},
  });
  try {
    const problem = await host.ready();
    if (problem) throw new Error(`The built guest program does not serve: ${problem}`);
    const page = await fetch(`http://127.0.0.1:${host.port}/`);
    if (!page.ok) throw new Error(`The built guest program answers with ${page.status}`);
    await page.arrayBuffer();
  } finally {
    host.end();
  }
}

export async function checkGuestProgram(
  bundle: string,
  env: NodeJS.ProcessEnv,
  home: string,
): Promise<string> {
  await serveOnce(bundle, home);
  const folder = managerFolder();
  if (!folder)
    return "the built guest program serves, and there is no service manager to prove it with";
  return `the built guest program is kept in and serves:\n${await runProof(bundle, { ...env, XDG_RUNTIME_DIR: folder })}`;
}
