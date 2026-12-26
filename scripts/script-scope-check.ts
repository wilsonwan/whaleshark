import { deepStrictEqual, ok, strictEqual } from "node:assert";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { AgentRecords, prepareRecordsFolder } from "../apps/server/src/agent-records.ts";
import { memoryReason, runCheck } from "../apps/server/src/schedules/check.ts";
import type { ScopeStarter } from "../apps/server/src/schedules/scope.ts";
import { findProgram } from "../apps/server/src/terminals/launch.ts";
import { systemSessionClock } from "../apps/server/src/timeline.ts";

/** A program in a session of its own that keeps the script's output open. */
const leaveProgram =
  "setsid sh -c 'echo $$ > left; exec sleep 300' & until [ -s left ]; do :; done";
const useMemory = `"$NODE" -e 'const held = []; for (;;) held.push(Buffer.alloc(8388608, 1))'`;
const smallLimit = "128M";

/** Runs scripts the way the server does. Throws on the first difference from what is expected. */
export async function checkScriptScope(log: (line: string) => void): Promise<void> {
  const systemdRun = findProgram("systemd-run", process.env.PATH);
  if (systemdRun === undefined) throw new Error("There is no systemd-run");
  const folder = mkdtempSync(join(tmpdir(), "ws-script-scope-"));
  const env = {
    HOME: folder,
    PATH: process.env.PATH ?? "",
    NODE: process.execPath,
    NAME: "a value",
    PWD: folder,
    "BASH_FUNC_whale%%": "() { echo whale; }",
  };
  const left = join(folder, "left");
  const lines: string[] = [];
  const processes = new AgentRecords({ folder: prepareRecordsFolder(folder), log });
  const check = (
    script: string,
    {
      scope = { systemdRun, env: process.env },
      signal = new AbortController().signal,
    }: { scope?: ScopeStarter | null; signal?: AbortSignal } = {},
  ) =>
    runCheck({
      processes,
      script,
      clock: systemSessionClock,
      signal,
      prepare: async () => ({ shell: "/bin/bash", cwd: folder, env }),
      scrub: (text) => text,
      scope: scope ?? undefined,
      log: (line) => lines.push(line),
    });
  const leftIsGone = async (what: string) => {
    const pid = Number(readFileSync(left, "utf8"));
    ok(pid > 1, "The left program wrote no id");
    for (let tries = 0; existsSync(`/proc/${pid}`); tries++) {
      ok(tries < 40, `A program of the script is left after ${what}`);
      await sleep(50);
    }
    rmSync(left);
    log(`- nothing is left after ${what}`);
  };
  try {
    const place = await check("cat /proc/self/cgroup");
    ok(
      place.kind === "work" && /\/whaleshark-script-[0-9a-f]+\.scope\n$/.test(place.output),
      `The script did not run in a scope of its own: ${JSON.stringify(place)} ${lines.join()}`,
    );
    log("- the script runs in a scope of its own");

    const literal = await check('echo "$$ ${NAME} $NAME %h"; ps -o pid= -p $$');
    ok(
      literal.kind === "work" && /^(\d+) a value a value %h\n\s*\1\n$/.test(literal.output),
      `The script was changed: ${JSON.stringify(literal)}`,
    );
    log("- $$ and ${NAME} reach the shell as they are");

    const surroundings = "env; pwd; ulimit -a; umask; grep Sig /proc/self/status; ls /proc/$$/fd";
    const [scoped, plain] = [await check(surroundings), await check(surroundings, { scope: null })];
    ok(scoped.kind === "work" && plain.kind === "work", "The surroundings could not be read");
    const mark = /^WHALESHARK_AGENT=([\da-f-]{36})$/m;
    const scopedMark = mark.exec(scoped.output)?.[1];
    const plainMark = mark.exec(plain.output)?.[1];
    ok(scopedMark && plainMark && scopedMark !== plainMark, "Each check needs its own mark");
    deepStrictEqual(
      scoped.output.replace(mark, "WHALESHARK_AGENT").split("\n").sort(),
      plain.output.replace(mark, "WHALESHARK_AGENT").split("\n").sort(),
      "The script's surroundings differ",
    );
    log("- environment, folder, limits, signals and open files are the same as without a scope");

    strictEqual((await check("exit 1")).kind, "no-work");
    const failed = await check("echo why >&2; exit 3");
    deepStrictEqual([failed.kind, failed.checkExit], ["failed", 3]);
    log("- exit codes keep their meaning");

    for (const code of [0, 1]) {
      const { kind } = await check(`${leaveProgram}; exit ${code}`);
      strictEqual(kind, code === 0 ? "work" : "no-work");
      await leftIsGone(`exit ${code}`);
    }
    const stop = new AbortController();
    const running = check(`${leaveProgram}; sleep 300`, { signal: stop.signal });
    while (!existsSync(left) || readFileSync(left, "utf8") === "") await sleep(20);
    stop.abort();
    await running;
    await leftIsGone("a stop of the server");

    const limited = { scope: { systemdRun, env: process.env, memoryMax: smallLimit } };
    for (const script of [`exec ${useMemory}`, useMemory, `${useMemory} || exit 1`]) {
      const result = await check(script, limited);
      ok(
        result.kind === "failed" && result.reason === memoryReason,
        `${script} over the limit gave ${JSON.stringify(result)}`,
      );
    }
    log("- a script over a small memory limit says so, whatever it exits with");

    deepStrictEqual(lines, [], "A script ran without a scope");
    const units = spawnSync(
      join(systemdRun, "..", "systemctl"),
      ["--user", "list-units", "--all", "--plain", "--no-legend", "whaleshark-script-*"],
      { encoding: "utf8" },
    );
    strictEqual(units.stdout.trim(), "", "Scopes are left");
    log("- no scope is left");
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}
