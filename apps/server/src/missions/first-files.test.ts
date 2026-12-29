import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { encodeDataFrame, missionNamesFeature } from "@whaleshark/protocol";
import { expect, onTestFinished, test, vi } from "vite-plus/test";
import { project } from "../tools/test-session-tools.ts";
import { filesComing, filesMissed, filesQuietMs, longestFilesMs } from "./first-files.ts";
import { longestNewsQuietMs } from "./hold.ts";
import { announceMs, libraryLimits } from "./library.ts";
import { quietMs } from "./missions.ts";
import { firstTurn } from "./opening.ts";
import { agent, begin, settle, setup } from "./test-missions.ts";
import { beginText } from "./words.ts";

const goal = "Carry out plan.md";
const only = { title: "Tea timer", icon: "", coordinator: agent, worker: agent };

function temporary(): string {
  const path = realpathSync(mkdtempSync(join(tmpdir(), "ws-first-files-")));
  onTestFinished(() => rmSync(path, { recursive: true, force: true }));
  return path;
}

function open(options: Parameters<typeof setup>[0] = {}) {
  const dataDir = options.dataDir ?? temporary();
  const h = setup({
    features: [missionNamesFeature],
    home: dataDir,
    folder: temporary(),
    library: { free: () => Infinity, limits: libraryLimits },
    ...options,
    dataDir,
  });
  let transfers = 0;
  const add = async (id: string, path: string) => {
    const transfer = ++transfers;
    const bytes = Buffer.from(path === "plan.md" ? "The colour is teal" : path);
    const { result, error } = await h.request(
      "attachments.upload",
      { name: "Picked.md", size: bytes.length, transfer, asFile: true },
      async () => {
        h.peer.connection.receive(encodeDataFrame(transfer, bytes));
        await settle();
      },
    );
    if (!result) throw new Error(JSON.stringify(error));
    const { entry } = await h.ask("missions.libraryAdd", {
      id,
      path,
      attachment: result.attachment.id,
    });
    await settle();
    return entry!;
  };
  const turns = (session: string) =>
    h.agent.opened
      .filter(({ options }) => options.sessionId === session)
      .flatMap((one) => one.turns);
  const say = async (session: string, text: string) => {
    const before = turns(session).length;
    await h.ask("sessions.send", { session, text });
    await vi.waitFor(() => expect(turns(session)).toHaveLength(before + 1));
    return turns(session).at(-1)!;
  };
  const create = (files: number | undefined, more: Parameters<typeof begin>[1] = {}) =>
    begin(h, { goal, icon: "", ...more, ...(files !== undefined && { files }) });
  return { ...h, add, turns, say, create, dataDir };
}

test("the first turn comes after the last file, and knows them all", async () => {
  const h = open();
  const { id, chief } = await h.create(2);
  await h.wake(quietMs * 2);
  await h.add(id, "plan.md");
  await h.wake(filesQuietMs - 1);
  expect(h.turns(chief)).toEqual([]);
  await h.add(id, "Brand/logo.svg");
  await h.wake(0);
  const [turn] = h.turns(chief);
  expect(turn).toContain("“plan.md”");
  expect(turn).toContain("“Brand/logo.svg”");
  expect(turn!.endsWith(firstTurn)).toBe(true);
  expect(turn).not.toContain("on the way");
  expect(await h.result("mission_file", { action: "read", path: "plan.md" }, chief)).toMatchObject({
    text: "The colour is teal",
  });
  await h.end(chief, "Shall I begin?");
  await h.wake(longestFilesMs);
  expect(h.turns(chief)).toHaveLength(1);
});

test("files that come at once do not shorten the first five seconds", async () => {
  const h = open();
  const { id, chief } = await h.create(1);
  await h.add(id, "plan.md");
  await h.wake(quietMs - 1);
  expect(h.turns(chief)).toEqual([]);
  await h.wake(1);
  expect(h.turns(chief)).toHaveLength(1);
});

test("when some never come, the turn goes ahead a minute after the last one and says so once", async () => {
  const h = open();
  const { id, chief } = await h.create(3);
  await h.wake(quietMs * 4);
  await h.add(id, "plan.md");
  await h.wake(filesQuietMs - 1);
  expect(h.turns(chief)).toEqual([]);
  await h.wake(1);
  const [turn] = h.turns(chief);
  expect(turn!.endsWith(filesMissed(2))).toBe(true);
  expect(turn).not.toContain("on the way");
  await h.end(chief, "Shall I begin?");

  await h.add(id, "late.md");
  const answer = await h.say(chief, "Yes");
  expect(answer).toContain("- new: “late.md”, added by the person");
  expect(answer).not.toContain("on the way");
  expect(answer).not.toContain("did not arrive");
});

test("without any file it waits a minute", async () => {
  const h = open();
  const { chief } = await h.create(1);
  await h.wake(filesQuietMs - 1);
  expect(h.turns(chief)).toEqual([]);
  await h.wake(1);
  expect(h.turns(chief)[0]!.endsWith(filesMissed(1))).toBe(true);
});

test("folders and pinning do not count as files or give the others more time", async () => {
  const h = open();
  const { id, chief } = await h.create(2);
  const file = await h.add(id, "Brand/picture.png");
  await h.wake(quietMs);
  await h.ask("missions.libraryFolder", { id, path: "Plans" });
  await h.ask("missions.libraryPin", { id, entry: file.id, pinned: true });
  await h.wake(filesQuietMs - quietMs - 1);
  expect(h.turns(chief)).toEqual([]);
  await h.wake(1);
  expect(h.turns(chief)[0]).toContain(filesMissed(1));
});

test("files added between two announcements count at once, also in a message", async () => {
  const h = open();
  const { id, chief } = await h.create(2);
  await h.add(id, "plan.md");
  await h.add(id, "Brand/logo.svg");
  const turn = await h.say(chief, "Begin");
  expect(turn).toContain("“Brand/logo.svg”");
  expect(turn).not.toContain("on the way");
});

test("after a burst the minute runs from the last file added", async () => {
  const h = open();
  const { id, chief } = await h.create(3);
  await h.add(id, "plan.md");
  await h.wake(announceMs - 1);
  await h.add(id, "picture.png");
  await h.wake(1);
  await h.wake(filesQuietMs - 2);
  expect(h.turns(chief)).toEqual([]);
  await h.wake(1);
  expect(h.turns(chief)[0]).toContain(filesMissed(1));
});

test("it never waits longer than ten minutes", async () => {
  const h = open();
  const { id, chief } = await h.create(500);
  const step = 50_000;
  for (let at = step; at < longestFilesMs; at += step) {
    await h.wake(step);
    await h.add(id, `${at}.md`);
  }
  await h.wake(step - 1);
  expect(h.turns(chief)).toEqual([]);
  await h.wake(1);
  expect(h.turns(chief)[0]!.endsWith(filesMissed(489))).toBe(true);
});

test("the person goes first, and hears nothing of files that are still to come as missing", async () => {
  const h = open();
  const { id, chief } = await h.create(3);
  await h.add(id, "plan.md");
  const first = await h.say(chief, "What is the colour?");
  expect(first).toContain("“plan.md”");
  expect(first).toContain(filesComing(2));
  await h.end(chief, "I look.");
  await h.add(id, "Brand/a.svg");
  const second = await h.say(chief, "And now?");
  expect(second).toContain("- new: “Brand/a.svg”");
  expect(second).toContain(filesComing(1));
  await h.end(chief, "Teal.");
  await h.add(id, "Brand/b.svg");
  expect(await h.say(chief, "Fine")).not.toContain("on the way");
  await h.end(chief, "Good.");
  await h.wake(longestFilesMs);
  expect(h.turns(chief)).toHaveLength(3);
});

test("after the wait nothing is on its way any more", async () => {
  const h = open();
  await h.create(undefined);
  const { chief } = await h.create(2);
  await h.wake(filesQuietMs);
  expect(await h.say(chief, "Hello")).not.toContain("on the way");
});

test("a later project stays silent, and its first message has the files", async () => {
  const h = open();
  await h.create(undefined);
  const { id, chief } = await h.create(1);
  expect((await h.ask("missions.get", { id })).mission.opening).toBe("waits");
  await h.add(id, "plan.md");
  await h.wake(longestFilesMs);
  expect(h.turns(chief)).toEqual([]);
  const turn = await h.say(chief, "Begin");
  expect(turn).toContain(goal);
  expect(turn).toContain("“plan.md”");
});

test("the first project with only files begins, too", async () => {
  const h = open();
  const { mission } = await h.ask("missions.create", { ...only, files: 1 });
  expect(mission.opening).toBe("begins");
  expect(mission).not.toHaveProperty("files");
  await h.add(mission.id, "plan.md");
  await h.wake();
  await vi.waitFor(() => expect(h.turns(mission.session!)).toHaveLength(1));
  expect(h.turns(mission.session!)[0]).toContain("“plan.md”");
});

test("after a restart the turn comes with the files that are there", async () => {
  const h = open();
  const { id, chief } = await h.create(3);
  await h.add(id, "plan.md");
  const after = open({ db: h.db, dataDir: h.dataDir });
  await after.wake();
  const [turn] = after.turns(chief);
  expect(turn).toContain("“plan.md”");
  expect(turn!.endsWith(firstTurn)).toBe(true);
});

test("a pause and an archive keep the turn back, also when all files came", async () => {
  const h = open();
  const { id, chief } = await h.create(2);
  await h.ask("missions.pause", { id, paused: true });
  await h.add(id, "plan.md");
  await h.wake(longestFilesMs);
  expect(h.turns(chief)).toEqual([]);
  await h.ask("missions.pause", { id, paused: false });
  await h.ask("missions.archive", { id, archived: true });
  await h.wake(longestNewsQuietMs);
  expect(h.turns(chief)).toEqual([]);
  await h.ask("missions.archive", { id, archived: false });
  await h.wake();
  expect(h.turns(chief)).toHaveLength(1);
  expect(h.turns(chief)[0]!.endsWith(filesMissed(1))).toBe(true);
});

test("an app that shows no greeting begins at once, and says what is on its way", async () => {
  const h = open({ features: [] });
  const { mission } = await h.ask("missions.create", {
    ...only,
    goal,
    folders: [project],
    files: 1,
  });
  await vi.waitFor(() => expect(h.turns(mission.session!)).toHaveLength(1));
  expect(h.turns(mission.session!)[0]).toContain(beginText);
  expect(h.turns(mission.session!)[0]).toContain(filesComing(1));
});

test("without a greeting a project with only files also begins at once", async () => {
  const h = open({ features: [] });
  const { mission } = await h.ask("missions.create", { ...only, files: 2 });
  expect(mission).not.toHaveProperty("opening");
  await vi.waitFor(() => expect(h.turns(mission.session!)).toHaveLength(1));
  expect(h.turns(mission.session!)[0]).toContain(filesComing(2));
});
