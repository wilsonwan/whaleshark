import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { expect, test } from "vite-plus/test";
import { endProcessesWith, processesWith } from "./test-processes.ts";
import { temporaryFolder } from "./test-support.ts";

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

test("a temporary folder is removed only after the programs that use it have ended", async () => {
  const { path, remove } = await temporaryFolder();
  const program = `i=0; echo ready; while :; do i=$(((i+1)%50)); echo > "$1/file-$i" || exit; done`;
  const child = spawn("sh", ["-c", program, "sh", path], {
    detached: true,
    stdio: ["ignore", "pipe", "ignore"],
  });
  await once(child.stdout, "data");
  try {
    await remove();
    expect(processesWith(path)).toEqual([]);
    expect(existsSync(path)).toBe(false);
  } finally {
    child.kill("SIGKILL");
  }
});
