import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { expect, test } from "vite-plus/test";
import { endProcessesWith, processesWith } from "./test-processes.ts";

function sleeper(marker: string) {
  return spawn("sh", ["-c", "sleep 600 & echo started; wait"], {
    detached: true,
    env: { PATH: "/usr/bin:/bin", MARKER: marker },
    stdio: ["ignore", "pipe", "ignore"],
  });
}

test("every process with the marker is gone, those started when another ended included", async () => {
  const marker = randomUUID();
  const other = sleeper(randomUUID());
  try {
    const first = sleeper(marker);
    const second = once(first, "exit").then(() => sleeper(marker));
    await Promise.all([once(first.stdout, "data"), once(other.stdout, "data")]);
    expect(processesWith(marker)).toHaveLength(2);
    await endProcessesWith(marker);
    expect((await second).pid).toBeGreaterThan(0);
    expect(processesWith(marker)).toEqual([]);
    expect(other.exitCode ?? other.signalCode).toBeNull();
  } finally {
    process.kill(-other.pid!, "SIGKILL");
  }
});
