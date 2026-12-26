import { existsSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vite-plus/test";
import { commitAll, git, initRepository, testGitEnvironment, write } from "./git-test-support.ts";
import {
  addProject,
  connect,
  folder,
  root,
  start,
  useSessionServers,
} from "./test-session-server.ts";

useSessionServers();

test("restart ends a commit blocked in a hook before accepting requests", async () => {
  const env = testGitEnvironment(root);
  initRepository(env, folder);
  write(folder, "tracked", "first");
  commitAll(env, folder);
  const head = () => git(env, folder, "rev-parse", "HEAD");
  const before = head();
  write(folder, "tracked", "second");
  git(env, folder, "add", "tracked");
  const gate = join(root, "gate");
  const started = join(root, "started");
  writeFileSync(
    join(folder, ".git", "hooks", "pre-commit"),
    `#!/bin/sh
echo "$PPID" > '${started}'
while [ ! -e '${gate}' ]; do sleep 0.05; done
`,
    { mode: 0o755 },
  );
  const server = await start("sessions", env);
  const client = await connect();
  const project = await addProject(client);
  const commit = client.client
    .call("git.commit", { target: { project }, message: "Second" })
    .catch(() => undefined);
  try {
    await expect
      .poll(() => existsSync(started) && Number(readFileSync(started, "utf8")), { timeout: 10000 })
      .toBeGreaterThan(1);
    const pid = Number(readFileSync(started, "utf8"));
    server.child.kill("SIGKILL");
    await server.exited;
    await commit;
    await start("sessions", env);
    expect(() => process.kill(-pid, 0)).toThrow(expect.objectContaining({ code: "ESRCH" }));
  } finally {
    writeFileSync(gate, "");
  }
  expect(head()).toBe(before);
}, 30000);

test.each([false, true])(
  "restart cleans up interrupted staging, lock replaced = %s",
  async (replace) => {
    const env = testGitEnvironment(root);
    initRepository(env, folder);
    write(folder, "tracked", "first");
    commitAll(env, folder);
    write(folder, "tracked", "second");
    const gitDir = join(folder, ".git");
    const lock = join(gitDir, "index.lock");
    const gate = join(root, "gate");
    const started = join(root, "started");
    writeFileSync(
      join(gitDir, "hooks", "post-index-change"),
      `#!/bin/sh
echo "$GIT_INDEX_FILE" > '${started}'
while [ ! -e '${gate}' ]; do sleep 0.05; done
`,
      { mode: 0o755 },
    );
    const server = await start("sessions", env);
    const client = await connect();
    const project = await addProject(client);
    const params = { target: { project }, message: "Second", all: true } as const;
    const commit = client.client.call("git.commit", params).catch(() => undefined);
    try {
      await expect
        .poll(() => existsSync(started) && readFileSync(started, "utf8").trim(), { timeout: 10000 })
        .toBeTruthy();
      const temporary = readFileSync(started, "utf8").trim();
      expect(existsSync(temporary)).toBe(true);
      expect(existsSync(lock)).toBe(true);
      server.child.kill("SIGKILL");
      await server.exited;
      await commit;
      if (replace) {
        unlinkSync(lock);
        writeFileSync(lock, "another writer");
      }
      await start("sessions", env);
      if (replace) expect(readFileSync(lock, "utf8")).toBe("another writer");
      else expect(existsSync(lock)).toBe(false);
      expect(existsSync(temporary)).toBe(false);
      expect(existsSync(temporary + ".lock")).toBe(false);
    } finally {
      writeFileSync(gate, "");
    }
    if (!replace) {
      const retry = await connect();
      const result = await retry.client.call("git.commit", params);
      expect(result.commit).toBe(git(env, folder, "rev-parse", "HEAD").trim());
    }
  },
  60000,
);
