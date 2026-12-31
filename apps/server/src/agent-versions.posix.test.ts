import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vite-plus/test";
import { readExitCode } from "./agent-versions.ts";
import { TestClock } from "./test-sessions.ts";

let folder: string;

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "ws-versions-"));
});

afterEach(() => {
  rmSync(folder, { recursive: true, force: true });
});

function script(body: string): string {
  const path = join(folder, "program");
  writeFileSync(path, `#!/bin/sh\n${body}\n`);
  chmodSync(path, 0o755);
  return path;
}

describe("readExitCode", () => {
  const env = { PATH: process.env.PATH ?? "/usr/bin:/bin" };
  const run = (body: string) =>
    readExitCode({ command: script(body), args: [], env, cwd: folder, clock: new TestClock() });

  test("gives the exit code, with both outputs of the program discarded", async () => {
    const outputs = join(folder, "outputs");
    expect(
      await run(
        `out=$(readlink /proc/$$/fd/1); err=$(readlink /proc/$$/fd/2); echo "$out $err" > "${outputs}"; echo name; exit 3`,
      ),
    ).toBe(3);
    expect(readFileSync(outputs, "utf8")).toBe("/dev/null /dev/null\n");
    expect(await run("exit 0")).toBe(0);
  });

  test("gives undefined for a program that a signal ended", async () => {
    expect(await run("kill -KILL $$")).toBeUndefined();
  });
});
