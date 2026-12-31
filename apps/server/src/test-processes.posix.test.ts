import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { dirname } from "node:path";
import { afterAll, expect, onTestFinished, test } from "vite-plus/test";
import { endProcessesWith, processesWith } from "./test-processes.ts";
import {
  fakeProgram,
  removeIsolatedEnvironment,
  startProcess,
  temporaryFolder,
} from "./test-support.ts";

afterAll(removeIsolatedEnvironment);

test.each(["exit", "SIGTERM", "cleanup then exit"])(
  "%s removes the isolated home while a child process group is still running",
  async (mode) => {
    const { path, remove } = await temporaryFolder();
    onTestFinished(remove);
    const support = new URL("./test-support.ts", import.meta.url).href;
    const runner = fakeProgram(
      path,
      `
      import { writeSync } from "node:fs";
      import { isolatedEnvironment, removeIsolatedEnvironment, startProcess } from ${JSON.stringify(support)};
      const { child } = startProcess(["-e", "setTimeout(() => {}, 30000)"]);
      if (!child.pid) throw new Error("Child did not start");
      writeSync(1, isolatedEnvironment().HOME);
      if (process.argv[2] === "cleanup then exit") removeIsolatedEnvironment();
      if (process.argv[2] === "SIGTERM") process.kill(process.pid, "SIGTERM");
      else process.exit(0);
    `,
      [mode],
    );
    const parent = startProcess(runner.args, { env: { TMPDIR: path } });
    expect(await parent.exited, parent.stderr()).toEqual(
      mode === "SIGTERM" ? { code: null, signal: "SIGTERM" } : { code: 0, signal: null },
    );
    const root = dirname(parent.stdout());
    expect(dirname(root)).toBe(path);
    expect(existsSync(root)).toBe(false);
  },
);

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
