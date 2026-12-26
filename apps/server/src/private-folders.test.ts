import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, vi } from "vite-plus/test";
import { Folders } from "./folders.ts";
import { movePrivateFolder, startWithoutFolder } from "./private-folders.ts";
import { sender } from "./sessions.ts";
import { setup, tick } from "./sessions-test-support.ts";
import {
  connect,
  dataDir,
  entityData,
  folder,
  home,
  start,
  turn,
  useSessionServers,
} from "./test-session-server.ts";

useSessionServers();

function moving() {
  const h = setup({ holdsSomethingToTrust: async () => false });
  const { projects, sessions } = h;
  const folders = new Folders({ home, dataDir, projectAt: (path) => projects.at(path)?.id });
  const { session } = startWithoutFolder(dataDir, projects, sessions, {
    project: "no-folder",
    agent: "test",
  });
  const move = () =>
    movePrivateFolder(session.id, { name: "Notes", parent: folder }, projects, sessions, folders);
  return { ...h, session, move };
}

test("an occupied destination leaves background work running", async () => {
  const { session, move, sessions, opened, report, clock, projects } = moving();
  sessions.send({ session: session.id, text: "Hello" });
  await tick();
  expect(opened[0]?.options.folder).toBe(projects.get(session.data.project)?.path);
  report({
    type: "background",
    works: [{ key: "job", kind: "command", text: "build", since: clock.now() }],
  });
  report({ type: "turn-ended", outcome: "done" });
  mkdirSync(join(folder, "Notes"));
  writeFileSync(join(folder, "Notes", ".hidden"), "keep");
  await expect(move()).rejects.toMatchObject({ code: "already_exists" });
  expect(opened[0]?.closes).toBe(0);
});

test("a file added while the agent closes still stops the move", async () => {
  const { session, move, sessions, report, failures, projects } = moving();
  sessions.send({ session: session.id, text: "Hello" });
  await tick();
  report({ type: "turn-ended", outcome: "done" });
  const destination = join(folder, "Notes");
  mkdirSync(destination);
  const file = join(destination, "keep");
  failures.onClose = () => writeFileSync(file, "new");
  await expect(move()).rejects.toMatchObject({ code: "already_exists" });
  expect(existsSync(file)).toBe(true);
  expect(existsSync(projects.get(session.data.project)!.path)).toBe(true);
});

test("a child working in the folder prevents the move until it finishes", async () => {
  const { session, move, sessions, opened, report } = moving();
  const parent = session.id;
  const params = {
    project: session.data.project,
    agent: "test",
    [sender]: { session: parent, signal: new AbortController().signal, childStart: { parent } },
  };
  const child = sessions.start(params).session;
  sessions.send({ session: child.id, text: "Hello" });
  await tick();
  await expect(move()).rejects.toMatchObject({ code: "session_busy" });
  expect(opened[0]?.closes).toBe(0);
  report({ type: "turn-ended", outcome: "done" });
  await tick();
  expect(opened.at(-1)?.options.sessionId).toBe(parent);
  report({ type: "turn-ended", outcome: "done" });
  await tick();
  expect((await move()).path).toBe(join(folder, "Notes"));
});

vi.setConfig({ testTimeout: 60_000 });

test("the scheduled sweep respects the switch and the archive age and both ways back restore the folder", async () => {
  await start("worktree-cleanup");
  const peer = await connect();
  const { client } = peer;
  const day = 86_400_000;
  async function advance(ms: number) {
    writeFileSync(join(home, "advance"), String(ms));
    await client.call("ping", {});
  }
  async function begin(archive = true) {
    const { session } = await client.call("sessions.start", {
      project: "no-folder",
      agent: "fake",
    });
    const project = await entityData(peer, "project", session.data.project);
    await client.call("projects.setTrust", { project: session.data.project, trust: "trusted" });
    if (archive) await client.call("sessions.archive", { session: session.id, archived: true });
    return { id: session.id, path: project.path };
  }
  await client.call("settings.update", { worktreeSweep: false, worktreeIdleDays: 2 });
  const explicit = await begin();
  const full = await begin();
  const file = join(full.path, ".hidden");
  writeFileSync(file, "keep");
  const active = await begin(false);
  await advance(3 * day);
  expect(existsSync(explicit.path)).toBe(true);
  const sent = await begin();
  await client.call("settings.update", { worktreeSweep: true });
  await advance(60_000);
  expect(existsSync(explicit.path)).toBe(false);
  await client.call("sessions.archive", { session: explicit.id, archived: false });
  expect(existsSync(explicit.path)).toBe(true);
  await advance(day);
  expect(existsSync(sent.path)).toBe(true);
  await advance(day);
  expect(existsSync(sent.path)).toBe(false);
  expect(existsSync(active.path)).toBe(true);
  expect(existsSync(file)).toBe(true);
  expect(await turn(peer, sent.id, "default")).toBe("done");
  expect(existsSync(sent.path)).toBe(true);
});
