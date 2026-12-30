import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, onTestFinished, test } from "vite-plus/test";
import { project } from "../tools/test-session-tools.ts";
import { fullPlan } from "./old-parts.ts";
import { MissionStore } from "./store.ts";
import {
  addParts,
  begin,
  type Harness,
  launchPart,
  lines,
  refused,
  settle,
  setup,
  start,
  watchThreads,
  withFolders,
  writeParts,
} from "./test-missions.ts";

function temporary() {
  const path = realpathSync(mkdtempSync(join(tmpdir(), "ws-threads-")));
  onTestFinished(() => rmSync(path, { recursive: true, force: true }));
  return path;
}

test("removing a folder and deleting an archived conversation keep both threads after restart", async () => {
  const dataDir = temporary();
  const folder = temporary();
  const h = withFolders({ dataDir }, ["tea", "Tea", folder]);
  const { id, chief } = await begin(h, { folders: [project, "tea"] });
  const sent = await watchThreads(h);
  const tea = await start(h, chief, "Tea prices", { folder: "tea" });
  const cups = await start(h, chief, "Cups", { folder: project });
  writeFileSync(join(folder, "prices.txt"), "Tea, 2");
  await h.result(
    "mission_file",
    { action: "add", from: "prices.txt", path: "prices.txt" },
    tea.session,
  );
  await h.end(tea.session, "The prices are ready.");
  await h.end(cups.session, "Two sizes.");
  h.clock.advance(1000);
  const parts = [
    { part: tea.id, state: "checking", note: "Tea costs two coins" },
    { part: cups.id, state: "working", note: "Two sizes" },
  ];
  await h.result("mission_part", { parts }, chief);
  const since = h.clock.now();
  const {
    threads: [suggestion],
  } = await h.result<{ threads: { id: string }[] }>(
    "mission_suggest",
    { threads: [{ title: "Orders", about: "Take orders", text: "Write an order form" }] },
    chief,
  );
  const next = suggestion!.id;
  await h.end(chief);
  const history = lines(h, chief);
  h.clock.advance(1000);
  await h.ask("projects.remove", { id: "tea" });
  await h.ask("sessions.archive", { session: cups.session, archived: true });
  expect(sent.of(cups.id)).toMatchObject({ state: "archived", session: cups.session });
  h.sessions.deleteArchived(cups.session);
  await settle();

  const check = async (read: Harness, directory: typeof sent) => {
    const detail = await read.ask("missions.get", { id });
    expect(detail.mission.folders).toEqual([project]);
    expect(detail.mission.goneFolders).toMatchObject([{ id: "tea" }]);
    const { threads } = await read.ask("missions.threads", { id });
    for (const { part, state, note } of parts) {
      const title = part === tea.id ? "Tea prices" : "Cups";
      const kept = detail.parts.find((one) => one.id === part)!;
      expect(kept).toMatchObject({ state, title, session: null, updatedAt: since, note });
      if (state === "working") expect(kept.starting).toBe(false);
      expect(kept.deletedWithFolder).toBe(part === tea.id ? true : undefined);
      const listed = threads.find((one) => one.id === part)!;
      expect(listed.deletedWithFolder).toBe(kept.deletedWithFolder);
      expect(listed).toMatchObject({
        title,
        state: "resolved",
        session: null,
        since,
        about: note,
        resolvedAt: null,
        resolvedBy: null,
      });
      expect(listed).not.toHaveProperty("suggestion");
      expect(directory.of(part)).toMatchObject({
        state: "resolved",
        session: null,
        since,
        about: note,
      });
      expect(directory.of(part)).not.toHaveProperty("suggestion");
      if (part === tea.id) expect(directory.of(part)).toHaveProperty("deletedWithFolder", true);
      else expect(directory.of(part)).not.toHaveProperty("deletedWithFolder");
    }
    expect(directory.of(next)).toMatchObject({
      state: "suggested",
      suggestion: { card: expect.any(String) },
    });
    const counts = await read.result<{ threads: object; parts: object }>("mission_read", {}, chief);
    expect(counts.threads).toEqual({ resolved: 2, suggested: 1 });
    expect(counts.parts).toEqual({ next: 1, working: 0, checking: 0, done: 2 });
    expect(directory.missions().findLast((one) => one.id === id)?.data).toMatchObject({
      needsYou: 0,
      done: 2,
      total: 3,
    });
    expect(lines(read, chief)).toEqual(history);
    const { entries } = await read.ask("missions.library", { id });
    expect(entries).toMatchObject([
      { path: "prices.txt", thread: { id: tea.id, title: "Tea prices" }, session: tea.session },
    ]);
    const { data } = await read.ask("media.read", {
      source: { mission: id, file: entries[0]!.id },
      offset: 0,
      length: 100,
    });
    expect(Buffer.from(data, "base64").toString()).toBe("Tea, 2");
    expect(read.failed).toEqual([]);
  };

  await check(h, sent);
  await h.stop();
  const after = setup({ db: h.db, dataDir });
  await check(after, await watchThreads(after));
  const started = await after.ask("missions.startThreads", {
    id,
    threads: [tea.id, cups.id, next],
  });
  expect(started.threads.map(({ state }) => state)).toEqual(["resolved", "resolved", "queued"]);
  await settle();
  const { threads } = await after.ask("missions.threads", { id });
  expect(threads.filter((thread) => thread.session !== null)).toMatchObject([
    { id: next, state: "working" },
  ]);
  await after.stop();
});

test("questions and reviews about a deleted conversation leave the waiting count", async () => {
  const h = setup();
  const { id, chief } = await begin(h);
  const { thread, session } = await start(h, chief, "Prices");
  await h.end(session);
  await h.result("mission_ask", { part: thread, text: "Which currency?" }, chief);
  await h.result("mission_ask", { kind: "look", session, text: "Check the prices" }, chief);
  const { ask } = await h.result<{ ask: string }>("mission_ask", { text: "Open the shop?" }, chief);
  const sent = await watchThreads(h);
  const summary = () => sent.missions().findLast((one) => one.id === id)?.data;
  await h.ask("sessions.archive", { session, archived: true });
  expect(summary()).toMatchObject({ needsYou: 3 });
  h.sessions.deleteArchived(session);
  await settle();
  expect(summary()).toMatchObject({ needsYou: 1 });
  expect((await h.ask("missions.get", { id })).asks).toHaveLength(3);
  await h.result("mission_ask", { close: ask }, chief);
  expect(summary()).toMatchObject({ needsYou: 0, hasAsks: true });
  const { asks } = await h.ask("missions.get", { id });
  expect(asks).toMatchObject([{ text: "Which currency?" }, { text: "Check the prices" }]);
  await h.ask("missions.answer", { id, ask: asks[0]!.id, text: "Pounds" });
  expect(summary()).toMatchObject({ needsYou: 0, hasAsks: true });
  await h.result("mission_ask", { close: asks[1]!.id }, chief);
  expect(summary()).not.toHaveProperty("hasAsks");
});

test("a folder deletion stays with a thread beyond the plan and the directory after restart", async () => {
  const h = withFolders({}, ["tea", "Tea", temporary()]);
  const { id, chief } = await begin(h, { folders: [project, "tea"] });
  const tea = await start(h, chief, "Prices", { folder: "tea" });
  await h.end(tea.session);
  await h.ask("projects.remove", { id: "tea" });
  h.clock.advance(1000);
  writeParts(h, id, fullPlan - 1);
  await addParts(h, chief, "Orders");
  await h.stop();
  const after = setup({ db: h.db });
  expect((await watchThreads(after)).first.has(tea.id)).toBe(false);
  const { parts } = await after.ask("missions.get", { id });
  expect(parts.some((part) => part.id === tea.id)).toBe(false);
  const { next } = await after.ask("missions.threads", { id });
  const { threads } = await after.ask("missions.threads", { id, before: next });
  expect(threads.find((thread) => thread.id === tea.id)).toMatchObject({
    state: "resolved",
    session: null,
    deletedWithFolder: true,
  });
  await after.stop();
});

test("a later conversation deleted on its own does not inherit a folder removal", async () => {
  const h = withFolders({}, ["tea", "Tea", temporary()]);
  const { id, chief } = await begin(h, { folders: [project, "tea"] });
  const first = await start(h, chief, "Prices", { folder: "tea" });
  await h.end(first.session);
  await h.ask("projects.remove", { id: "tea" });
  const part = async () => (await h.ask("missions.get", { id })).parts[0]!;
  expect((await part()).deletedWithFolder).toBe(true);
  const second = await launchPart(h, chief, first.id, { folder: project });
  expect((await part()).deletedWithFolder).toBeUndefined();
  await h.end(second);
  await h.ask("sessions.archive", { session: second, archived: true });
  h.sessions.deleteArchived(second);
  expect(await part()).toMatchObject({ id: first.id, session: null });
  expect((await part()).deletedWithFolder).toBeUndefined();
  expect((await h.ask("missions.threads", { id })).threads[0]).not.toHaveProperty(
    "deletedWithFolder",
  );
});

test("an archived session keeps its standing until deletion, then its recorded resolution wins", async () => {
  const h = setup();
  const { id, chief } = await begin(h);
  const { thread, session } = await start(h, chief, "Prices");
  await h.end(session);
  const resolvedAt = h.clock.now();
  await h.ask("missions.changeThread", { id, thread, resolved: true });
  h.clock.advance(1000);
  await h.result("mission_part", { parts: [{ part: thread, note: "Prices checked" }] }, chief);
  await h.ask("sessions.archive", { session, archived: true });
  await h.stop();
  const after = setup({ db: h.db });
  const read = async () => (await after.ask("missions.threads", { id })).threads[0];
  expect(await read()).toMatchObject({ state: "archived", session });
  after.sessions.deleteArchived(session);
  expect(await read()).toMatchObject({
    state: "resolved",
    session: null,
    since: resolvedAt,
    resolvedAt,
    resolvedBy: "person",
    about: "Prices checked",
  });
  await after.stop();
});

test("old project records need no repair or folder guess", async () => {
  const h = setup();
  const { id, chief } = await begin(h);
  const store = new MissionStore(h.db);
  const part = {
    id: "p".repeat(22),
    title: "Menu",
    state: "working",
    detail: "Write the menu",
    note: "Three drinks",
    updatedAt: h.clock.now(),
  };
  store.savePart(id, part);
  const before = store.part(id, part.id);
  const { threads } = await h.ask("missions.threads", { id });
  expect(threads).toMatchObject([
    {
      id: part.id,
      state: "resolved",
      since: part.updatedAt,
      session: null,
      about: part.note,
      resolvedBy: null,
    },
  ]);
  expect((await h.ask("missions.get", { id })).parts[0]).not.toHaveProperty("deletedWithFolder");
  expect(await h.ask("missions.startThreads", { id, threads: [part.id] })).toEqual({
    threads: [{ id: part.id, state: "resolved" }],
  });
  expect(await refused(h, chief, "mission_follow_up", { thread: part.id, text: "More" })).toContain(
    "conversation was deleted",
  );
  await h.ask("missions.changeThread", { id, thread: part.id, resolved: true });
  await h.result("mission_reached", { how: "The menu is ready." }, chief);
  expect((await h.ask("missions.get", { id })).mission.state).toBe("reached");
  expect(store.part(id, part.id)).toEqual(before);
  expect(store.thread(id, part.id)).toBeUndefined();
});

test("editing an old finished part without a conversation does not name a resolver", async () => {
  const h = setup();
  const { id, chief } = await begin(h);
  const store = new MissionStore(h.db);
  const part = "d".repeat(22);
  const since = h.clock.now();
  store.savePart(id, {
    id: part,
    title: "Cups",
    state: "done",
    detail: "",
    note: "",
    updatedAt: since,
  });
  const standing = async () => (await h.ask("missions.threads", { id })).threads[0];
  const kept = { state: "resolved", session: null, since, resolvedAt: since, resolvedBy: null };
  expect(await standing()).toMatchObject(kept);
  h.clock.advance(1000);
  await h.result("mission_part", { parts: [{ part, note: "Two sizes" }] }, chief);
  expect(await standing()).toMatchObject({ ...kept, about: "Two sizes" });
});
