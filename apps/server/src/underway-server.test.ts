import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, expect, onTestFinished, test } from "vite-plus/test";
import {
  addProject,
  connect,
  folder,
  root,
  start,
  startSession,
  useSessionServers,
  waitForState,
} from "./test-session-server.ts";
import { AndroidSetup } from "./devices/android-setup.ts";
import { archives, startGoogle } from "./devices/test-catalogue.ts";
import { FakePlatform } from "./devices/test-platform.ts";
import { serveContent, TestClock } from "./dictation/test-downloads.ts";
import type { Call } from "./methods.ts";
import { setupHandlers } from "./test-connection.ts";
import type { ProtocolClient } from "./test-support.ts";

useSessionServers("all");

let project: string;

beforeAll(async () => {
  await start("sessions", { SHELL: "/bin/sh" });
  project = await addProject(await connect());
});

const isBusy = async ({ client }: ProtocolClient) =>
  (await client.call("server.activity", {})).busy;

const waiting = (sign: string) => `until [ -e '${join(root, sign)}' ]; do sleep 0.05; done`;
const give = (sign: string) => writeFileSync(join(root, sign), "");

test("the server is busy while the check of an automation runs", async () => {
  const client = await connect();
  const session = await startSession(client, "fake", project);
  const { schedule } = await client.client.call("schedules.create", {
    name: "Look at the tide",
    enabled: true,
    prompt: "silent",
    script: waiting("checked"),
    trigger: { kind: "time", time: { kind: "every", minutes: 60 } },
    target: { kind: "self", session },
  });
  expect(await isBusy(client)).toBe(false);
  await client.client.call("schedules.runNow", { id: schedule.id });
  await expect.poll(() => isBusy(client)).toBe(true);
  give("checked");
  await expect.poll(() => isBusy(client)).toBe(false);
});

test("the server is busy while a worktree is made", async () => {
  const git = (...args: string[]) => execFileSync("git", args, { cwd: folder, stdio: "ignore" });
  git("init", "-q", "-b", "main");
  const author = ["-c", "user.name=Ada", "-c", "user.email=ada@example.com"];
  git(...author, "-c", "commit.gpgsign=false", "commit", "-q", "--allow-empty", "-m", "Begin");
  writeFileSync(join(folder, ".git/hooks/post-checkout"), `#!/bin/sh\n${waiting("made")}\n`, {
    mode: 0o755,
  });
  const client = await connect();
  expect(await isBusy(client)).toBe(false);
  const started = client.client.call("sessions.start", {
    project,
    agent: "fake",
    worktree: { base: { kind: "current" }, hint: "tide" },
  });
  await expect.poll(() => isBusy(client)).toBe(true);
  give("made");
  await started;
  expect(await isBusy(client)).toBe(false);
});

test("an agent in the middle of a step is told, and one that waits for the person is not", async () => {
  const client = await connect();
  const isMidStep = async () => (await client.client.call("server.activity", {})).midStep;
  const asks = await startSession(client, "fake", project, "ask");
  await client.client.call("sessions.send", { session: asks, text: "edit" });
  await waitForState(client, asks, "needs-you");
  expect(await isMidStep()).toBe(false);
  const works = await startSession(client, "fake", project);
  await client.client.call("sessions.send", { session: works, text: "steps" });
  await expect.poll(isMidStep).toBe(true);
  await client.client.call("sessions.stop", { session: works });
  await expect.poll(isMidStep).toBe(false);
});

test("the server stays busy while Android tools download and unpack", async () => {
  const google = await startGoogle();
  const devices = new FakePlatform();
  const tools = new AndroidSetup({
    folder: join(root, "android"),
    clock: new TestClock(),
    host: { platform: "linux", arch: "x64" },
    source: google.source,
    log: () => {},
    freeDisk: async () => 100 * 1024 ** 3,
    missing: async () => ["emulator"],
    versions: () => [],
    installed: async () => {},
  });
  devices.setup = tools;
  onTestFinished(async () => {
    await tools.close();
    await google.close();
  });
  const handlers = setupHandlers({ devices });
  const call = {} as Call;
  const busy = async () => (await handlers["server.activity"]({}, call)).busy;
  let release: (() => Promise<void>) | undefined;
  google.route("/android/repository/emulator-linux.zip", (request, response) => {
    release = () => serveContent(archives.emulator, request, response);
  });
  const unpacking: Promise<boolean>[] = [];
  tools.watch(() => {
    if (tools.state(["emulator"])?.progress?.isUnpacking) unpacking.push(busy());
  });
  expect(await busy()).toBe(false);
  const { offer } = await handlers["devices.toolsOffer"]({}, call);
  await handlers["devices.installTools"]({ offer }, call);
  await expect.poll(() => release).toBeDefined();
  expect(await busy()).toBe(true);
  await release!();
  await expect.poll(busy).toBe(false);
  expect(await Promise.all(unpacking)).toContain(true);
});
