import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { gitRunner } from "./git-run.ts";
import { commitAll, git, testGitEnvironment } from "./git-test-support.ts";
import { createProject } from "./new-folder.ts";
import type { StoredProject } from "./projects.ts";
import { endProcessesWith } from "./test-processes.ts";
import { TestClock } from "./test-sessions.ts";

let root: string;

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "ws-newfolder-")));
});

afterEach(async () => {
  await endProcessesWith(root);
  rmSync(root, { recursive: true, force: true });
});

test("a commit that hangs is ended in time, and the next one works", async () => {
  const hooks = join(root, "hooks");
  const hook = join(hooks, "pre-commit");
  const hangs = join(root, "hangs");
  mkdirSync(hooks);
  writeFileSync(hook, `#!/bin/sh\ntouch '${hangs}'\nsleep 600\n`);
  chmodSync(hook, 0o755);
  const env = testGitEnvironment(root, `[core]\n\thooksPath = ${hooks}\n`);
  const clock = new TestClock();
  const log = vi.fn<(line: string) => void>();
  const folder = join(root, "site");
  const making = createProject(
    { name: "site", parent: root },
    {
      home: root,
      projectsFolder: () => "~/projects",
      folders: {
        make: async () => {
          mkdirSync(folder);
          return folder;
        },
      },
      projects: {
        checkRoom: () => {},
        isInsideUntrusted: () => false,
        add: (path, trust) => ({ id: "p", name: "site", path, trust, env: [] }) as StoredProject,
      },
      runGit: gitRunner({ environment: async () => env, clock }),
      clock,
      log,
    },
  );
  await vi.waitFor(() => expect(existsSync(hangs)).toBe(true), 20_000);
  expect(existsSync(join(folder, ".git", "index.lock"))).toBe(true);
  clock.advance(10_000);
  expect(await making).toMatchObject({
    project: { path: folder, trust: "trusted" },
    noCommit: { reason: "failed", message: "Git did not answer within 10 seconds." },
  });
  expect(log).toHaveBeenCalledOnce();
  rmSync(hook);
  commitAll(env, folder);
  expect(git(env, folder, "ls-files")).toBe("README.md\n");
});
