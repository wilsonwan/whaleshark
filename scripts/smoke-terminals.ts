import { readdirSync, readFileSync, realpathSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { hostEntryPath } from "../apps/server/src/terminals/launch.ts";

export function terminalProcesses(dataDir: string, shell: string) {
  const path = realpathSync(dataDir);
  function matches(pid: number) {
    try {
      const args = readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0");
      return (
        (args.length === 6 &&
          args[1] === "--disable-sigusr1" &&
          args[2] === hostEntryPath &&
          args[3] === "--data" &&
          args[4] === path) ||
        (args.length === 3 && args[0] === "/bin/sh" && args[1] === shell)
      );
    } catch (caught) {
      if (!(caught instanceof Error && "code" in caught)) throw caught;
      return false;
    }
  }
  const running = () =>
    readdirSync("/proc")
      .filter((entry) => /^\d+$/.test(entry))
      .map(Number)
      .filter(matches);
  async function stop() {
    const deadline = Date.now() + 10000;
    for (;;) {
      const pids = running();
      if (!pids.length) return;
      if (Date.now() > deadline) throw Error("The smoke run's terminal processes did not stop");
      for (const pid of pids) {
        if (!matches(pid)) continue;
        try {
          process.kill(pid, "SIGTERM");
        } catch (error) {
          if (matches(pid)) throw error;
        }
      }
      await delay(20);
    }
  }
  return { running, stop };
}
