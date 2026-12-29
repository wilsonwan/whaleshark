import { spawn } from "node:child_process";
import { mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, expect, onTestFinished, test } from "vite-plus/test";
import {
  removeIsolatedEnvironment,
  temporaryFolder,
  withTimeout,
} from "../apps/server/src/test-support.ts";
import { missionPartStates } from "../packages/protocol/src/index.ts";
import { makeLargeProject, memoryFiles, type LargeProject } from "./large-project.ts";
import { playProject } from "./speed-project.ts";
import { connectTo, readWholeSession, startServer, stopServer } from "./speed-support.ts";

const checkout = fileURLToPath(new URL("..", import.meta.url));
const size = {
  parts: { working: 3, checking: 2, next: 4, done: 11 },
  chat: 60,
  partItems: 60,
  decisions: 15,
  otherSessions: 20,
};

let project: LargeProject;
let removeFolder = async () => {};

beforeAll(async () => {
  const { path, remove } = await temporaryFolder();
  removeFolder = remove;
  project = await makeLargeProject(checkout, path, size);
}, 60_000);

afterAll(async () => {
  await removeFolder();
  removeIsolatedEnvironment();
});

test("a server opens the made project with everything in it", async () => {
  const server = await startServer(checkout, "sessions", project);
  const app = await connectTo(project);
  onTestFinished(async () => {
    app.close();
    await stopServer(server);
  });
  const { client } = app;
  const { entities } = await client.call("directory.subscribe", {});
  const sessions = entities.flatMap((entity) => (entity.kind === "session" ? entity.data : []));
  const withSession = size.parts.working + size.parts.checking + size.parts.done;
  expect(sessions).toHaveLength(1 + withSession + size.otherSessions);
  expect(sessions.filter(({ state }) => state !== "done")).toEqual([]);

  const { parts, decisions, asks, files } = await client.call("missions.get", {
    id: project.mission,
  });
  for (const state of missionPartStates)
    expect(
      parts.filter((part) => part.state === state),
      state,
    ).toHaveLength(size.parts[state]);
  expect(decisions).toHaveLength(size.decisions);
  expect(decisions.some(({ differs }) => differs)).toBe(true);
  expect(asks.map(({ kind }) => kind)).toEqual(["question", "look"]);
  expect(files).toHaveLength(memoryFiles);

  await client.call("timeline.subscribe", { session: project.chat });
  const chat = await readWholeSession(app, project.chat);
  expect(chat.map(({ seq }) => seq)).toEqual(chat.map((_, index) => index + 1));
  expect(chat).toHaveLength(size.chat);
  for (const { session, title } of parts) {
    if (session === null) continue;
    const { items } = await client.call("timeline.subscribe", { session });
    expect(items.at(-1)?.seq, title).toBe(size.partItems);
  }
  expect(server.stderr()).not.toMatch(/error|fail|could not|corrupt|invalid/i);
}, 60_000);

test("plays every part of the scenario with a made project and times it", async () => {
  const { times, amounts } = await playProject(checkout, project);
  expect(Object.keys(times)).toEqual([
    "start, with a large project",
    "read the lists",
    "read the project",
    "open the chat",
    "read all of the chat",
    "open a part",
    "make a project",
    "read the project, while 16 work",
    "a change arrives, while 16 work",
    "first answer in the chat, while 16 work",
  ]);
  for (const [name, ms] of Object.entries(times)) expect(ms, name).toBeGreaterThan(0);
  expect(Object.keys(amounts)).toEqual(["the lists", "the project", "events in 5 busy seconds"]);
  for (const [name, { bytes }] of Object.entries(amounts)) expect(bytes, name).toBeGreaterThan(0);
  expect(amounts["events in 5 busy seconds"]!.events).toBeGreaterThan(0);
}, 120_000);

test.runIf(process.platform === "linux")(
  "leaves nothing behind when it is stopped",
  async () => {
    const { path, remove } = await temporaryFolder();
    onTestFinished(remove);
    const folder = join(path, "tmp");
    mkdirSync(folder);
    const child = spawn(process.execPath, ["scripts/speed.ts", "--project"], {
      cwd: checkout,
      env: { ...process.env, TMPDIR: folder },
      stdio: ["ignore", "ignore", "pipe"],
    });
    onTestFinished(() => void child.kill("SIGKILL"));
    const ended = new Promise((resolve) => child.once("close", resolve));
    let told = "";
    child.stderr.setEncoding("utf8").on("data", (text: string) => {
      const before = told;
      told += text;
      if (told.includes("Once to warm up") && !before.includes("Once to warm up"))
        child.kill("SIGINT");
    });
    expect(await withTimeout(ended, 60_000, "the script to end"), told).toBe(130);
    expect(readdirSync(folder)).toEqual([]);
  },
  90_000,
);
