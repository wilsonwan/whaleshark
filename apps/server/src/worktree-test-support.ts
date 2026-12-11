import { randomUUID } from "node:crypto";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, vi } from "vite-plus/test";
import { pathWith, writeGitWrapper, type GitEnvironment } from "./git-test-support.ts";
import { TestClock } from "./test-sessions.ts";
import type { SessionClock } from "./timeline.ts";
import { createTimeLimitMs } from "./worktrees.ts";

/**
 * A Git whose commands that hold one of `words` wait until the test opens that word's gate. Each
 * waiting command writes its pid to a file in `pids`, for the test to count and to kill at the end.
 */
export function steppedGit(
  scene: { root: string; env: GitEnvironment; pids: string },
  words: readonly string[],
) {
  const { root, env, pids } = scene;
  const bin = join(root, `bin-${randomUUID()}`);
  const calls = join(root, `calls-${randomUUID()}`);
  const id = randomUUID();
  const gate = (word: string) => join(root, `gate-${id}-${words.indexOf(word)}`);
  const prefix = (word: string) => `step-${id}-${words.indexOf(word)}-`;
  writeGitWrapper(
    bin,
    env,
    [
      `printf '%s\\n' "$*" >> '${calls}'`,
      `case " $* " in`,
      ...words.map(
        (word) => `*" ${word} "*)
echo $$ > '${pids}/${prefix(word)}'$$
while [ ! -e '${gate(word)}' ] && kill -0 $PPID 2>/dev/null; do sleep 0.01; done;;`,
      ),
      "esac",
    ].join("\n"),
  );
  return {
    environment: { ...env, PATH: pathWith(env, bin) },
    open: (word: string) => writeFileSync(gate(word), ""),
    started: (word: string) =>
      readdirSync(pids).filter((name) => name.startsWith(prefix(word))).length,
    calls: () => (existsSync(calls) ? readFileSync(calls, "utf8").split("\n").filter(Boolean) : []),
  };
}

export function waitForStep(steps: { started: (word: string) => number }, word: string, count = 1) {
  return vi.waitFor(() => expect(steps.started(word)).toBe(count), { timeout: 60_000 });
}

/** A test clock that counts the creations waiting for their repository's turn. */
export function watchedClock() {
  const clock = new TestClock();
  const waiting = new Set<unknown>();
  const watched: SessionClock = {
    now: () => clock.now(),
    setTimeout: (callback, ms) => {
      const handle = clock.setTimeout(() => {
        waiting.delete(handle);
        callback();
      }, ms);
      if (ms === createTimeLimitMs) waiting.add(handle);
      return handle;
    },
    clearTimeout: (handle) => {
      waiting.delete(handle);
      clock.clearTimeout(handle);
    },
  };
  return { clock, watched, waiting: () => waiting.size };
}

/** Kills every process whose pid a file in `pids` holds, with its process group. */
export function killListed(pids: string): void {
  for (const name of readdirSync(pids)) {
    const pid = Number(readFileSync(join(pids, name), "utf8"));
    if (!Number.isInteger(pid) || pid <= 1) continue;
    for (const target of [-pid, pid]) {
      try {
        process.kill(target, "SIGKILL");
      } catch {
        continue;
      }
    }
  }
}
