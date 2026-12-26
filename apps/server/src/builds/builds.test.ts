import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, onTestFinished, test, vi } from "vite-plus/test";
import { PointStore } from "../going-back/store.ts";
import { deleteProjectRecords } from "../project-records.ts";
import { testPages } from "../test-sessions.ts";
import { setupConnection, setupHandlers } from "../test-connection.ts";
import { projectId, setup, tick } from "../tools/test-secrets.ts";
import type { BuildsOptions } from "./builds.ts";
import { createBuildHandlers } from "./handlers.ts";
import { otherArchive, testApk } from "./test-apk.ts";

const hour = 60 * 60_000;
const pantry = { path: "out/pantry.apk", name: "Pantry", about: "Quick add" };

async function open(buildBytes?: number) {
  const dataDir = mkdtempSync(join(tmpdir(), "ws-builds-"));
  onTestFinished(() => rmSync(dataDir, { recursive: true }));
  const files = new Map([[pantry.path, testApk()]]);
  const readBuild: BuildsOptions["readBuild"] = (_session, path, _signal, keep) => {
    const bytes = files.get(path)!;
    async function* pieces() {
      yield bytes.subarray(0, 10);
      yield bytes.subarray(10);
    }
    return keep(bytes.length, pieces());
  };
  const h = setup({
    copies: true,
    pages: { ...testPages, dataDir, readBuild, ...(buildBytes && { buildBytes }) },
  });
  const { builds } = h.sessions;
  const session = await h.started();
  const offer = async (input: object = pantry, id = session) => {
    if (!h.sessions.turnRunning(id)) h.sessions.send({ session: id, text: "Build it" });
    await tick();
    const { result } = h.call(id, "device_offer_build", input);
    const answer = await result;
    return "text" in answer
      ? (JSON.parse(answer.text) as { build: string; app: string; size: number })
      : answer;
  };
  const offered = async (input?: object, id?: string) => {
    const answer = await offer(input, id);
    if (!("build" in answer)) throw new Error(JSON.stringify(answer));
    return answer.build;
  };
  const cards = (id = session) => h.items(id).filter((item) => item.kind === "build");
  const folder = join(dataDir, "builds");
  const kept = () =>
    existsSync(folder)
      ? readdirSync(folder)
          .flatMap((name) => readdirSync(join(folder, name)))
          .sort()
      : [];
  return { ...h, kept, builds, session, files, offer, offered, cards, folder };
}

test("a build that an agent offers is a card, and stays as it was offered", async () => {
  const h = await open();
  const { size, build, app } = (await h.offer()) as { build: string; app: string; size: number };
  expect({ size, app }).toEqual({ size: testApk().length, app: "com.example.pantry" });
  expect(h.cards()).toMatchObject([
    {
      kind: "build",
      build,
      name: "Pantry",
      about: "Quick add",
      platform: "android",
      app: "com.example.pantry",
      size,
      state: "ready",
    },
  ]);
  h.files.set(pantry.path, testApk("com.example.pantry", { more: "changed" }));
  expect(readFileSync(h.builds.find(build).file).equals(testApk())).toBe(true);
});

test("a newer build of the same app takes the place of the earlier one in its session", async () => {
  const h = await open();
  const first = await h.offered();
  h.files.set("other.apk", testApk("com.example.other"));
  const other = await h.offered({ ...pantry, path: "other.apk", name: "Other" });
  const elsewhere = await h.offered(pantry, await h.started());
  const second = await h.offered();
  expect(h.cards().map(({ build, state }) => [build, state])).toEqual([
    [first, "replaced"],
    [other, "ready"],
    [second, "ready"],
  ]);
  expect(() => h.builds.find(first)).toThrow("This build is not kept any more.");
  expect(h.builds.find(elsewhere).app).toBe("com.example.pantry");
  expect(h.kept()).toEqual([other, elsewhere, second].map((id) => `${id}.apk`).sort());
});

test("the oldest builds go when there is no room, and one that is too large is refused", async () => {
  const { length } = testApk();
  const h = await open(length * 2);
  const first = await h.offered();
  const other = await h.started();
  const second = await h.offered(pantry, other);
  const third = await h.offered(pantry, await h.started());
  expect(h.cards()).toMatchObject([{ build: first, state: "gone" }]);
  expect(h.cards(other)).toMatchObject([{ build: second, state: "ready" }]);
  h.files.set(pantry.path, testApk("com.example.pantry", { more: "x".repeat(3 * length) }));
  h.files.set("big.apk", Buffer.concat([testApk(), Buffer.alloc(2 * length)]));
  expect(await h.offer({ ...pantry, path: "big.apk" })).toEqual({
    error: "storage_full: There is no room for this build.",
  });
  expect(h.kept()).toEqual([`${second}.apk`, `${third}.apk`].sort());
});

test("only an app is offered, and nothing stays of another file", async () => {
  const h = await open();
  h.files.set("readme.apk", otherArchive);
  expect(await h.offer({ ...pantry, path: "readme.apk" })).toEqual({
    error: "invalid_params: Give an .apk file, as the build of an Android app makes it.",
  });
  for (const input of [
    { ...pantry, name: "Two\nlines" },
    { ...pantry, name: "" },
    { ...pantry, about: "x".repeat(200) },
  ])
    expect(await h.offer(input)).toMatchObject({
      error: expect.stringContaining("does not fit"),
    });
  expect(h.cards()).toEqual([]);
  expect(h.kept()).toEqual([]);
});

test("discarded builds make room before older builds are evicted", async () => {
  const h = await open(2 * testApk().length);
  const first = await h.offered(pantry, h.session);
  utimesSync(join(h.folder, h.session, first + ".apk"), 1, 1);
  const other = await h.started();
  await h.offered(pantry, other);
  const points = new PointStore(h.db);
  points.leave(other, h.cards(other)[0]!.seq);
  h.builds.start();
  onTestFinished(() => h.builds.stop());
  h.clock.advance(hour);
  points.forgetLeft(other);
  const last = await h.offered(pantry, await h.started());
  expect(h.kept().sort()).toEqual([first, last].map((id) => id + ".apk").sort());
});

test.each([true, false])(
  "a new build replaces only the card in the offering conversation (copy: %s)",
  async (inCopy) => {
    const { h, build, copy } = await copiedBuild();
    const offering = inCopy ? copy : h.session;
    const other = inCopy ? h.session : copy;
    const next = await h.offered(pantry, offering);
    expect(h.cards(offering)).toMatchObject([
      { build, state: "replaced" },
      { build: next, state: "ready" },
    ]);
    expect(h.cards(other)).toMatchObject([{ build, state: "ready" }]);
    expect(readFileSync(h.builds.find(build).file)).toEqual(testApk());
    h.report({ type: "turn-ended", outcome: "done" });
    await h.offered(pantry, other);
    expect(h.kept()).not.toContain(build + ".apk");
  },
);

async function copiedBuild(limit?: number) {
  const h = await open(limit);
  const build = await h.offered();
  h.report({ type: "reference", reference: "ses_a" });
  h.report({ type: "point", point: { before: "msg_one" } });
  h.report({ type: "turn-ended", outcome: "done" });
  const { session: copy } = h.sessions.copySession({
    session: h.session,
    item: h.items(h.session)[0]!.id,
  });
  const points = new PointStore(h.db);
  const { seq } = h.cards()[0]!;

  return { h, build, copy, points, seq };
}

test.each([false, true])(
  "a copy keeps its build after the original forgets it (undo first: %s)",
  async (undoFirst) => {
    const { h, build, copy, points, seq } = await copiedBuild();
    points.leave(copy, seq);
    points.leave(h.session, seq);
    h.builds.start();
    onTestFinished(() => h.builds.stop());
    expect(() => h.builds.find(build)).toThrow("This build is not kept any more.");
    if (undoFirst) {
      points.comeBack(copy, seq, h.sessions);
      expect(h.builds.find(build).session).toBe(copy);
    }
    points.forgetLeft(h.session);
    h.clock.advance(hour);
    expect(h.kept()).toEqual([build + ".apk"]);
    if (!undoFirst) points.comeBack(copy, seq, h.sessions);
    expect(Buffer.from(await h.builds.read(build, 0, testApk().length))).toEqual(testApk());
    points.leave(copy, seq);
    points.forgetLeft(copy);
    h.clock.advance(hour);
    expect(h.kept()).toEqual([]);
  },
);

test("a copy keeps its build after the original is deleted", async () => {
  const { h, build, copy, points, seq } = await copiedBuild();
  points.db.prepare("DELETE FROM timeline_items WHERE session_id = ?").run(h.session);
  h.builds.removeSessions([h.session]);
  expect(h.builds.find(build).session).toBe(copy);
  points.leave(copy, seq);
  points.forgetLeft(copy);
  h.builds.removeSessions([h.session]);
  expect(() => h.builds.find(build)).toThrow("not kept");
});

test("a shared build still counts towards the limit when the original replaces it", async () => {
  const { h, build, copy } = await copiedBuild(testApk().length);
  const next = await h.offered();
  expect(h.cards()).toMatchObject([
    { build, state: "replaced" },
    { build: next, state: "ready" },
  ]);
  expect(h.cards(copy)).toMatchObject([{ build, state: "gone" }]);
  expect(h.kept()).toEqual([next + ".apk"]);
});

test("evicting a shared build updates its visible copy", async () => {
  const { h, build, copy, points, seq } = await copiedBuild(testApk().length);
  points.leave(h.session, seq);
  await h.offered(pantry, await h.started());
  expect(h.cards(copy)).toMatchObject([{ build, state: "gone" }]);
});

test("undo in the original restores the APK after a copy replaces its build", async () => {
  const { h, build, copy, points, seq } = await copiedBuild();
  points.leave(h.session, seq);
  const next = await h.offered(pantry, copy);
  points.comeBack(h.session, seq, h.sessions);
  expect(h.cards()).toMatchObject([{ build, state: "ready" }]);
  expect(readFileSync(h.builds.find(build).file)).toEqual(testApk());
  expect(h.cards(copy)).toMatchObject([
    { build, state: "replaced" },
    { build: next, state: "ready" },
  ]);
});

test("undo in a copy notices a build replaced in the original", async () => {
  const { h, build, copy, points, seq } = await copiedBuild();
  points.leave(copy, seq);
  await h.offered();
  points.comeBack(copy, seq, h.sessions);
  expect(h.cards(copy)).toMatchObject([{ id: build, state: "gone" }]);
});

test("undo marks a build gone when another session needed the space", async () => {
  const h = await open(testApk().length);
  const first = await h.offered(pantry);
  const points = new PointStore(h.db);
  const card = h.cards()[0]!;
  points.leave(h.session, card.seq);
  expect(() => h.builds.find(first)).toThrow("This build is not kept any more.");
  await h.offered(pantry, await h.started());
  points.comeBack(h.session, card.seq, h.sessions);
  expect(h.cards()).toMatchObject([{ id: first, state: "gone" }]);
});

test("files without a build go each hour, and those of a project with it", async () => {
  const h = await open();
  const build = await h.offered();
  const left = join(h.folder, h.session, "left.apk");
  writeFileSync(left, "x");
  h.builds.start();
  onTestFinished(() => h.builds.stop());
  expect(h.kept()).toEqual([`${build}.apk`]);
  writeFileSync(left, "x");
  h.clock.advance(hour);
  expect(h.kept()).toEqual([`${build}.apk`]);
  h.builds.removeSessions(deleteProjectRecords(h.db, projectId, h.clock.now()).sessions);
  expect(h.kept()).toEqual([]);
});

test("a client reads the file part by part, each before its reply, until the build is gone", async () => {
  const h = await open();
  const build = await h.offered();
  const client = setupConnection({
    handlers: { ...setupHandlers(), ...createBuildHandlers(h.builds) },
  });
  client.hello();
  let id = 0;
  const read = async (offset: number, length: number) => {
    const own = ++id;
    client.request(own, "builds.read", { build, offset, length, transfer: own });
    return vi.waitFor(() => {
      const reply = client.sent.find((each) => each.type === "reply" && each.id === own);
      if (!reply) throw new Error("No reply yet");
      return {
        reply,
        bytes: client.data.filter(({ transfer }) => transfer === own).map(({ bytes }) => bytes),
      };
    });
  };
  const whole = testApk();
  const first = await read(0, 100);
  const rest = await read(100, 1024 * 1024);
  expect(first.reply).toMatchObject({ result: {} });
  expect(Buffer.concat([...first.bytes, ...rest.bytes]).equals(whole)).toBe(true);
  expect([first.bytes.length, rest.bytes.length]).toEqual([1, 1]);
  expect(await read(whole.length, 100)).toMatchObject({
    reply: { error: { code: "invalid_params" } },
    bytes: [],
  });
  expect(await read(0, 1024 * 1024 + 1)).toMatchObject({
    reply: { error: { code: "invalid_params" } },
  });
  await h.offered();
  expect(await read(0, 100)).toMatchObject({
    reply: { error: { code: "not_found", message: "This build is not kept any more." } },
    bytes: [],
  });
});

test.skipIf(process.getuid?.() === 0)(
  "an unreadable folder does not stop startup or hourly cleanup",
  async () => {
    const h = await open();
    const id = await h.offered();
    const other = await h.offered(pantry, await h.started());
    const folder = join(h.folder, h.session);
    chmodSync(folder, 0o000);
    try {
      h.builds.start();
      onTestFinished(() => h.builds.stop());
      h.clock.advance(hour);
      expect(h.failed).toEqual([]);
      await expect(h.builds.read(id, 0, 1)).rejects.toMatchObject({
        code: "internal",
        message: "Cannot check this build right now. Try again later.",
      });
      expect(h.builds.find(other).size).toBe(testApk().length);
    } finally {
      chmodSync(folder, 0o700);
    }
    expect(h.builds.find(id).size).toBe(testApk().length);
  },
);

test.skipIf(process.getuid?.() === 0)(
  "an offer fails only in the session whose builds it cannot inspect",
  async () => {
    const h = await open();
    const first = await h.offered();
    const other = await h.started();
    const folder = join(h.folder, h.session);
    chmodSync(folder, 0o300);
    try {
      expect(await h.offer()).toEqual({
        error: "internal: Cannot check the builds of this session.",
      });
      await h.offered(pantry, other);
    } finally {
      chmodSync(folder, 0o700);
    }
    expect(readdirSync(folder)).toEqual([`${first}.apk`]);
    expect(h.cards()).toMatchObject([{ build: first, state: "ready" }]);
    const second = await h.offered();
    expect(h.cards()).toMatchObject([
      { build: first, state: "replaced" },
      { build: second, state: "ready" },
    ]);
  },
);
