import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vite-plus/test";
import {
  addProject,
  connect,
  folder,
  root,
  start,
  startSession,
  useSessionServers,
} from "./test-session-server.ts";
import type { ProtocolClient } from "./test-support.ts";

useSessionServers();

const isBusy = async ({ client }: ProtocolClient) =>
  (await client.call("server.activity", {})).busy;

const waiting = () => `until [ -e '${join(root, "go")}' ]; do sleep 0.05; done`;
const go = () => writeFileSync(join(root, "go"), "");

test("the server is busy while the check of an automation runs", async () => {
  await start("sessions", { SHELL: "/bin/sh" });
  const client = await connect();
  const session = await startSession(client);
  const { schedule } = await client.client.call("schedules.create", {
    name: "Look at the tide",
    enabled: true,
    prompt: "silent",
    script: waiting(),
    trigger: { kind: "time", time: { kind: "every", minutes: 60 } },
    target: { kind: "self", session },
  });
  expect(await isBusy(client)).toBe(false);
  await client.client.call("schedules.runNow", { id: schedule.id });
  await expect.poll(() => isBusy(client)).toBe(true);
  go();
  await expect.poll(() => isBusy(client)).toBe(false);
});

test("the server is busy while a worktree is made", async () => {
  const git = (...args: string[]) => execFileSync("git", args, { cwd: folder, stdio: "ignore" });
  git("init", "-q", "-b", "main");
  const author = ["-c", "user.name=Ada", "-c", "user.email=ada@example.com"];
  git(...author, "-c", "commit.gpgsign=false", "commit", "-q", "--allow-empty", "-m", "Begin");
  writeFileSync(join(folder, ".git/hooks/post-checkout"), `#!/bin/sh\n${waiting()}\n`, {
    mode: 0o755,
  });
  await start();
  const client = await connect();
  const project = await addProject(client);
  expect(await isBusy(client)).toBe(false);
  const started = client.client.call("sessions.start", {
    project,
    agent: "fake",
    worktree: { base: { kind: "current" }, hint: "tide" },
  });
  await expect.poll(() => isBusy(client)).toBe(true);
  go();
  await started;
  expect(await isBusy(client)).toBe(false);
});
