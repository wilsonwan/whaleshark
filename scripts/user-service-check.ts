import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { defaultDataDir, serverArgs, socketPathFor } from "../apps/server/src/paths.ts";
import { ServiceManager, unitPath, type ServiceContext } from "../apps/server/src/service.ts";
import { checkServer } from "../apps/server/src/check.ts";
import { unitName } from "../apps/server/src/unit.ts";

/**
 * Checks the real user service on this machine: install, status, restart after a crash, stop,
 * start and uninstall. It refuses to run when the unit is already installed, and leaves the
 * machine as it found it, apart from the data folder and lingering. It throws on the first
 * failure, after uninstalling what it installed.
 */
export async function checkUserService(
  context: ServiceContext,
  log: (line: string) => void,
): Promise<void> {
  const path = unitPath(context);
  if (existsSync(path)) {
    throw new Error(`${unitName} is already installed at ${path}, so the check does not run`);
  }
  const manager = new ServiceManager(context);
  const problem = manager.unreachable();
  if (problem !== undefined) throw new Error(`No user service manager: ${problem}`);
  const loadState = manager.systemctl("show", "--property=LoadState", "--value", unitName);
  if (loadState.stdout.trim() !== "not-found") {
    throw new Error(
      `${unitName} is already known to the user service manager, so the check does not run`,
    );
  }

  const socketPath = socketPathFor(defaultDataDir(context.home));
  const cli = (...args: string[]) => {
    const result = spawnSync(process.execPath, serverArgs(args), {
      env: context.env,
      encoding: "utf8",
      timeout: 120_000,
    });
    for (const line of `${result.stdout}${result.stderr}`.trimEnd().split("\n")) {
      if (line) log(`    ${line}`);
    }
    return { code: result.status, stdout: result.stdout };
  };
  const systemctl = (...args: string[]) => {
    const result = manager.systemctl(...args);
    if (!result.ok) throw new Error(`systemctl --user ${args.join(" ")} failed: ${result.problem}`);
    return result.stdout.trim();
  };
  const mainPid = () => Number(systemctl("show", "--property=MainPID", "--value", unitName));
  const step = (name: string) => log(`- ${name}`);
  const ok = (what: string) => log(`  ok: ${what}`);

  let installed = false;
  try {
    step("install");
    installed = true;
    expectEqual(cli("install").code, 0, "the exit code of install");
    await waitFor(() => socketAnswers(socketPath), 10_000, `a server to answer on ${socketPath}`);
    ok(`the server answers on ${socketPath}`);

    step("status");
    const report = cli("status");
    expectEqual(report.code, 0, "the exit code of status");
    for (const line of ["Installed: yes", "Enabled: yes", "Running: yes", "Server answers: yes"]) {
      if (!report.stdout.split("\n").some((reported) => reported.startsWith(line))) {
        throw new Error(`status did not report "${line}"`);
      }
    }
    ok("installed, enabled, running and answering");

    step("SIGKILL to the server");
    const killed = mainPid();
    if (!(killed > 0)) throw new Error("The service has no main process");
    process.kill(killed, "SIGKILL");
    ok(`killed pid ${killed}`);
    await waitFor(
      async () => {
        const pid = mainPid();
        return pid > 0 && pid !== killed && (await socketAnswers(socketPath));
      },
      10_000,
      "the service to start a new server that answers",
    );
    ok(`the service started pid ${mainPid()}, which answers`);

    step("systemctl --user stop");
    systemctl("stop", unitName);
    expectEqual(
      systemctl("show", "--property=ExecMainStatus", "--value", unitName),
      "0",
      "the server's exit code",
    );
    if (existsSync(socketPath)) throw new Error(`${socketPath} is still there after the stop`);
    ok("the server exited with code 0 and removed its socket file");

    step("systemctl --user start");
    systemctl("start", unitName);
    await waitFor(() => socketAnswers(socketPath), 10_000, `a server to answer on ${socketPath}`);
    ok("the server answers again");

    step("uninstall");
    expectEqual(cli("uninstall").code, 0, "the exit code of uninstall");
    installed = false;
    if (existsSync(path)) throw new Error(`${path} is still there after uninstall`);
    if (await socketAnswers(socketPath)) throw new Error("A server still answers after uninstall");
    ok("the unit is removed and nothing answers");
  } finally {
    if (installed) {
      log("- uninstalling after the failure");
      cli("uninstall");
    }
  }
}

/** Whether a server exchanges hellos and answers `ping` on the socket. */
async function socketAnswers(path: string): Promise<boolean> {
  return (await checkServer(path)).kind === "answers";
}

function expectEqual(actual: unknown, expected: unknown, what: string): void {
  if (actual !== expected) {
    throw new Error(`Expected ${what} to be ${String(expected)}, got ${String(actual)}`);
  }
}

async function waitFor(
  condition: () => boolean | Promise<boolean>,
  timeoutMs: number,
  what: string,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await condition())) {
    if (Date.now() > deadline)
      throw new Error(`Timed out after ${timeoutMs} ms waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}
