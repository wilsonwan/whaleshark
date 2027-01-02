import { renameSync, existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, vi } from "vite-plus/test";
import { Folders } from "./folders.ts";
import { MissionStore, newId } from "./missions/store.ts";
import { cleanPrivateFolders, movePrivateFolder, startWithoutFolder } from "./private-folders.ts";
import { sender } from "./sessions.ts";
import { setup, tick } from "./sessions-test-support.ts";
import {
  addProject,
  timeline,
  known,
  startSession,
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
  const h = setup({ copies: true, holdsSomethingToTrust: async () => false });
  const { projects, sessions } = h;
  const folders = new Folders({ home, dataDir, projectAt: (path) => projects.at(path)?.id });
  const { session } = startWithoutFolder(dataDir, projects, sessions, {
    project: "no-folder",
    agent: "test",
  });
  const move = (id = session.id) =>
    movePrivateFolder(id, { name: "Notes", parent: folder }, projects, sessions, folders);
  return { ...h, session, move };
}

test("making a folder from a copy closes the original before the next turn", async () => {
  const { session, sessions, move, opened, report, items } = moving();
  sessions.send({ session: session.id, text: "first" });
  await tick();
  report({ type: "reference", reference: "original" });
  report({ type: "point", point: { before: "first" } });
  report({ type: "turn-ended", outcome: "done" });
  const copy = sessions.copySession({
    session: session.id,
    item: items(session.id)[0]!.id,
  }).session;
  const project = await move(copy);
  expect(opened[0]!.closes).toBe(1);
  sessions.send({ session: session.id, text: "second" });
  await tick();
  expect(opened.at(-1)!.options.folder).toBe(project.path);
});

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

test("the cleanup after quiet days leaves the folder of a project alone", async () => {
  const { session, sessions, projects, db } = moving();
  const other = startWithoutFolder(dataDir, projects, sessions, {
    project: "no-folder",
    agent: "test",
  });
  const own = session.data.project;
  const agent = { agent: "test", model: null, thinkingLevel: null };
  new MissionStore(db).save({
    id: newId(),
    title: "Kites",
    icon: "",
    goal: "Kites",
    endless: true,
    folders: [own],
    coordinator: agent,
    worker: agent,
    maxSessions: 1,
    rules: "",
    state: "working",
    reached: null,
    seenAt: 1,
    toldAt: 1,
    createdAt: 1,
    updatedAt: 1,
    archivedAt: 1,
  });
  for (const { id } of [session, other.session])
    await sessions.archive({ session: id, archived: true });
  cleanPrivateFolders(db, projects, Number.MAX_SAFE_INTEGER, 14);
  expect(existsSync(projects.get(own)!.path)).toBe(true);
  expect(existsSync(projects.get(other.session.data.project)!.path)).toBe(false);
});

test("a session that cannot start leaves no private folder", () => {
  const { projects, sessions } = moving();
  const before = projects.list().length;
  vi.spyOn(sessions, "start").mockImplementation(() => {
    throw new Error("The disk is full");
  });
  const begin = () =>
    startWithoutFolder(dataDir, projects, sessions, { project: "no-folder", agent: "test" });
  expect(begin).toThrow("The disk is full");
  expect(projects.list()).toHaveLength(before);
  expect(readdirSync(join(dataDir, "without-folder"))).toHaveLength(1);
});

vi.setConfig({ testTimeout: 60_000 });

test("an archived Pi conversation prevents moving its project", async () => {
  await start("pi");
  const peer = await connect();
  const project = await addProject(peer);
  const session = await startSession(peer, "pi", project, "full-access");
  expect(await turn(peer, session, "hello")).toBe("done");
  await peer.client.call("sessions.archive", { session, archived: true });
  const path = folder + "-new";
  renameSync(folder, path);
  // Archiving stops the agent, and until that has ended the move is refused as busy.
  await vi.waitFor(
    () =>
      expect(peer.client.call("projects.relocate", { project, path })).rejects.toThrow(
        /Pi cannot resume/,
      ),
    20_000,
  );
});

test.each(["original", "copy", "undo"])(
  "Pi keeps its conversation and folder when it cannot move (%s)",
  async (kind) => {
    await start("pi");
    const peer = await connect();
    const { session } = await peer.client.call("sessions.start", {
      project: "no-folder",
      agent: "pi",
      mode: "full-access",
    });
    await peer.client.call("projects.setTrust", {
      project: session.data.project,
      trust: "trusted",
    });
    expect(await turn(peer, session.id, "hello")).toBe("done");
    const item = known(await timeline(peer, session.id)).find((entry) => entry.kind === "user")!.id;
    if (kind === "undo")
      await peer.client.call("sessions.goBack", { session: session.id, item, keepFiles: true });
    const target =
      kind === "copy"
        ? (await peer.client.call("sessions.copy", { session: session.id, item })).session
        : session.id;
    await expect(
      peer.client.call("projects.create", { session: target, name: "Notes", parent: folder }),
    ).rejects.toThrow(/Pi cannot resume/);
    expect(existsSync(join(folder, "Notes"))).toBe(false);
    if (kind === "undo") await peer.client.call("sessions.undoGoBack", { session: session.id });
    expect(await turn(peer, session.id, "continue")).toBe("done");
  },
);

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
