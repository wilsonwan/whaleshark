import {
  chmodSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, onTestFinished, test, vi } from "vite-plus/test";
import { errorCode, maxImagePageBytes } from "@whaleshark/protocol";
import { MethodError } from "../method-error.ts";
import { GivenSecrets } from "../given-secrets.ts";
import { PointStore } from "../going-back/store.ts";
import { deleteProjectRecords } from "../project-records.ts";
import { Recordings } from "../recordings/recordings.ts";
import { testPages } from "../test-sessions.ts";
import { projectId, setup } from "../tools/test-secrets.ts";

const hour = 60 * 60_000;
const about = { title: "The empty list", recommend: "Take it: the list says what to do." };
const sentences = [{ at: 500, text: "I press Connect." }];
const picture = (size = 100) =>
  Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    Buffer.alloc(size),
  ]);

async function open(proofBytes?: number) {
  const dataDir = mkdtempSync(join(tmpdir(), "ws-proofs-"));
  onTestFinished(() => rmSync(dataDir, { recursive: true }));
  const files = new Map([
    ["a.png", picture()],
    ["b.png", picture(50)],
  ]);
  const readPicture = async (_session: string, path: string) => {
    const bytes = files.get(path);
    if (!bytes) throw new MethodError(errorCode.notFound, "There is no such file.");
    return bytes;
  };
  const h = setup({
    copies: true,
    pages: { ...testPages, dataDir, readPicture, ...(proofBytes && { proofBytes }) },
  });
  const { proofs } = h.sessions;
  const session = await h.started();
  const recordings = new Recordings({
    dataDir,
    uid: process.getuid?.() ?? 1000,
    devices: () => {
      throw new Error("No device is recorded here");
    },
    clock: h.clock,
    log: () => {},
    fail: () => {},
  });
  /** Puts a recording where the server keeps them, and gives its id. */
  const recorded = (video: Buffer, of = session) => {
    const at = join(dataDir, "recordings", of);
    mkdirSync(at, { recursive: true, mode: 0o700 });
    const about = { width: 576, height: 1280, size: video.length, duration: 4_000, sentences };
    for (const [ending, bytes] of [
      ["mp4", video],
      ["jpg", picture()],
      ["json", JSON.stringify({ ...about, endedAt: h.clock.now() })],
    ] as const)
      writeFileSync(join(at, `film.${ending}`), bytes, { mode: 0o600 });
    return "film";
  };
  const film = (recording: string, id = session) =>
    proofs.show(id, { ...about, recording }, new GivenSecrets(), new AbortController().signal, {
      recordings,
    });
  const show = (input: object, id = session) => h.call(id, "show_proof", input).result;
  const cards = (id = session) => h.items(id).filter((item) => item.kind === "proof");
  const shown = async (input: object, id = session) => {
    expect(await show({ ...about, ...input }, id)).toEqual({ text: "Shown." });
    return cards(id).at(-1)!.id;
  };
  const folder = join(dataDir, "proofs");
  const kept = () =>
    existsSync(folder)
      ? readdirSync(folder).flatMap((name) => readdirSync(join(folder, name)))
      : [];
  return {
    ...h,
    recordings,
    recorded,
    film,
    proofs,
    session,
    files,
    show,
    shown,
    cards,
    folder,
    kept,
  };
}

test("a proof is a card with its advice, and its pictures stay as they were shown", async () => {
  const h = await open();
  const id = await h.shown({ before: "a.png", after: "b.png" });
  expect(h.cards()).toMatchObject([
    {
      id,
      proof: id,
      title: about.title,
      advice: about.recommend,
      shows: { kind: "comparison" },
      state: "ready",
    },
  ]);
  h.files.set("a.png", picture(7));
  expect((await h.proofs.picture(h.session, id, "before"))?.bytes).toEqual(picture());
  expect((await h.proofs.picture(h.session, id, "after"))?.bytes).toEqual(picture(50));
  expect(await h.proofs.picture(h.session, id, "picture")).toBeUndefined();
  const folder = join(h.folder, h.session, id);
  expect(statSync(folder).mode & 0o777).toBe(0o700);
  expect(statSync(join(folder, "before")).mode & 0o777).toBe(0o600);
});

test("a proof reads one page at a time and keeps its version across pages", async () => {
  const h = await open();
  const bytes = picture(maxImagePageBytes);
  bytes.fill(42, maxImagePageBytes);
  h.files.set("large.png", bytes);
  const id = await h.shown({ picture: "large.png" });
  const first = await h.proofs.picture(h.session, id, "picture");
  expect(first?.bytes.length).toBe(maxImagePageBytes);
  expect(first?.bytes.buffer.byteLength).toBe(maxImagePageBytes);
  expect(first?.next).toBe(maxImagePageBytes);
  const after = { version: first!.version, offset: maxImagePageBytes };
  const last = await h.proofs.picture(h.session, id, "picture", after);
  expect(last).toEqual({
    version: first!.version,
    mediaType: "image/png",
    size: bytes.length,
    bytes: bytes.subarray(maxImagePageBytes),
    next: null,
  });
  await expect(
    h.proofs.picture(h.session, id, "picture", { ...after, version: "other" }),
  ).rejects.toMatchObject({ code: errorCode.changed });
});

test("a recording becomes the video of a proof, which is read in parts", async () => {
  const h = await open();
  const video = Buffer.from("0123456789");
  const id = h.recorded(video);
  expect(await h.film(id, await h.started())).toEqual({
    error: "not_found: This session has no such recording.",
  });
  expect(await h.film(id)).toEqual({ text: "Shown." });
  const [card] = h.cards();
  expect(card).toMatchObject({
    shows: { kind: "video", width: 576, height: 1280, size: 10, duration: 4_000, sentences },
  });
  const read = async (offset: number, length: number, session = h.session) =>
    Buffer.from(await h.proofs.readVideo(session, card!.id, offset, length)).toString();
  expect(await read(0, 4)).toBe("0123");
  expect(await read(8, 4)).toBe("89");
  await expect(read(10, 1)).rejects.toMatchObject({ code: errorCode.invalidParams });
  await expect(read(0, 4, await h.started())).rejects.toMatchObject({ code: errorCode.notFound });
  expect((await h.proofs.picture(h.session, card!.id, "picture"))?.bytes).toEqual(picture());
  expect(statSync(join(h.folder, h.session, card!.id, "video")).mode & 0o777).toBe(0o600);
  expect(h.recordings.take(h.session, id)).toBeUndefined();
});

test("a prototype is a page of the same session", async () => {
  const h = await open();
  const page = h.call(h.session, "show_page", { title: "Settings", html: "<p>Hi</p>" });
  const answer = await page.result;
  if (!("text" in answer)) throw new Error("The page was not shown");
  const { page: id } = JSON.parse(answer.text) as { page: string };
  await h.shown({ page: id });
  expect(h.cards()).toMatchObject([{ shows: { kind: "prototype", page: id } }]);
  expect(h.kept()).toEqual([]);
  expect(await h.show({ ...about, page: id }, await h.started())).toMatchObject({
    error: expect.stringMatching(/^not_found:/),
  });
});

test("a proof shows exactly one thing, and nothing stays of one that fails", async () => {
  const h = await open();
  for (const input of [
    {},
    { before: "a.png" },
    { picture: "a.png", page: "p" },
    { picture: "a.png", before: "a.png", after: "b.png" },
    { picture: "a.png", title: "Two\nlines" },
  ])
    expect(await h.show({ ...about, ...input })).toEqual({
      error: expect.stringContaining("exactly one of recording"),
    });
  expect(await h.show({ ...about, before: "a.png", after: "gone.png" })).toEqual({
    error: "not_found: There is no such file.",
  });
  expect(h.cards()).toEqual([]);
  expect(h.kept()).toEqual([]);
});

test("no other session has the pictures, and an item id is no path", async () => {
  const h = await open();
  const id = await h.shown({ picture: "a.png" });
  expect(await h.proofs.picture(await h.started(), id, "picture")).toBeUndefined();
  expect(await h.proofs.picture(h.session, `../${h.session}/${id}`, "picture")).toBeUndefined();
});

test("the oldest proofs go when there is no room, and one that is too large is refused", async () => {
  const { length } = picture();
  const h = await open(length * 2);
  const first = await h.shown({ picture: "a.png" });
  const second = await h.shown({ picture: "a.png" });
  const third = await h.shown({ picture: "a.png" });
  expect(h.cards().map(({ id, state }) => [id, state])).toEqual([
    [first, "gone"],
    [second, "ready"],
    [third, "ready"],
  ]);
  expect(await h.proofs.picture(h.session, first, "picture")).toBeUndefined();
  h.files.set("big.png", picture(length * 2));
  expect(await h.show({ ...about, picture: "big.png" })).toEqual({
    error: "storage_full: There is no room for this proof.",
  });
  expect(h.kept().sort()).toEqual([second, third].sort());
});

test("discarded proofs make room before older proofs are evicted", async () => {
  const h = await open(2 * picture().length);
  const first = await h.shown({ picture: "a.png" }, h.session);
  utimesSync(join(h.folder, h.session, first, "picture"), 1, 1);
  const other = await h.started();
  await h.shown({ picture: "a.png" }, other);
  const points = new PointStore(h.db);
  points.leave(other, h.cards(other)[0]!.seq);
  h.proofs.start();
  onTestFinished(() => h.proofs.stop());
  h.clock.advance(hour);
  points.forgetLeft(other);
  const last = await h.shown({ picture: "a.png" }, await h.started());
  expect(h.kept().sort()).toEqual([first, last].sort());
});

test("undo marks a proof gone when another session needed the space", async () => {
  const h = await open(picture().length);
  const first = await h.shown({ picture: "a.png" });
  const points = new PointStore(h.db);
  const card = h.cards()[0]!;
  points.leave(h.session, card.seq);
  expect(await h.proofs.picture(h.session, first, "picture")).toBeUndefined();
  await h.shown({ picture: "a.png" }, await h.started());
  points.comeBack(h.session, card.seq, h.sessions);
  expect(h.cards()).toMatchObject([{ id: first, state: "gone" }]);
});

test("files without a proof go each hour, and those of a project with it", async () => {
  const h = await open();
  const id = await h.shown({ picture: "a.png" });
  const left = join(h.folder, h.session, "left");
  mkdirSync(left);
  h.proofs.start();
  onTestFinished(() => h.proofs.stop());
  expect(h.kept()).toEqual([id]);
  mkdirSync(left);
  h.clock.advance(hour);
  expect(h.kept()).toEqual([id]);
  expect(readFileSync(join(h.folder, h.session, id, "picture"))).toEqual(picture());
  h.proofs.removeSessions(deleteProjectRecords(h.db, projectId, h.clock.now()).sessions);
  expect(h.kept()).toEqual([]);
});

test.skipIf(process.getuid?.() === 0)(
  "an unreadable folder does not stop startup or hourly cleanup",
  async () => {
    const h = await open(picture().length * 2);
    const id = await h.shown({ picture: "a.png" });
    const other = await h.shown({ picture: "a.png" });
    writeFileSync(join(h.folder, h.session, other, "picture"), picture(300));
    const folder = join(h.folder, h.session, id);
    utimesSync(join(folder, "picture"), 1, 1);
    chmodSync(folder, 0o000);
    try {
      h.proofs.start();
      onTestFinished(() => h.proofs.stop());
      const left = join(h.folder, h.session, "left");
      mkdirSync(left);
      h.clock.advance(hour);
      expect(h.failed).toEqual([]);
      expect(existsSync(left)).toBe(false);
      expect(h.logs).toContainEqual(expect.stringMatching(/proofs.*EACCES/));
      expect((await h.proofs.picture(h.session, other, "picture"))?.bytes).toEqual(picture(300));
    } finally {
      chmodSync(folder, 0o700);
    }
    expect((await h.proofs.picture(h.session, id, "picture"))?.bytes).toEqual(picture());
    h.clock.advance(hour);
    expect(h.cards().map(({ state }) => state)).toEqual(["gone", "gone"]);
  },
);

function refuseLink() {
  vi.mocked(linkSync).mockImplementationOnce(() => {
    throw Object.assign(new Error("No links"), { code: "EXDEV" });
  });
}

function finishAndCopy(h: Awaited<ReturnType<typeof open>>) {
  h.report({ type: "reference", reference: "ses_a" });
  h.report({ type: "point", point: { before: "msg_one" } });
  h.report({ type: "turn-ended", outcome: "done" });
  return h.sessions.copySession({ session: h.session, item: h.items(h.session)[0]!.id }).session;
}

test("an older copy keeps the picture its parent discarded", async () => {
  const h = await open();
  const photo = await h.shown({ picture: "a.png" });
  const parent = finishAndCopy(h);
  const { session } = h.sessions.copySession({ session: parent, item: h.items(parent)[0]!.id });
  for (const copy of [parent, session]) rmSync(join(h.folder, copy), { recursive: true });
  const points = new PointStore(h.db);
  points.leave(parent, h.cards(parent)[0]!.seq);
  points.forgetLeft(parent);
  h.proofs.start();
  onTestFinished(() => h.proofs.stop());
  expect((await h.proofs.picture(session, photo, "picture"))?.bytes).toEqual(picture());
  expect(await h.proofs.picture(parent, photo, "picture")).toBeUndefined();
});

test("a copy without links cannot exceed the proof allowance", async () => {
  const h = await open(picture().length);
  const photo = await h.shown({ picture: "a.png" });
  refuseLink();
  expect(() => finishAndCopy(h)).toThrow(expect.objectContaining({ code: errorCode.storageFull }));
  expect(h.kept()).toEqual([photo]);
  expect((await h.proofs.picture(h.session, photo, "picture"))?.bytes).toEqual(picture());
});

test("making room keeps an archived copy of a picture still in use", async () => {
  const h = await open(2 * picture().length);
  const photo = await h.shown({ picture: "a.png" });
  const copy = finishAndCopy(h);
  await h.sessions.archive({ session: copy, archived: true });
  const other = await h.started();
  const older = await h.shown({ picture: "a.png" }, other);
  utimesSync(join(h.folder, other, older, "picture"), 1, 1);
  await h.shown({ picture: "a.png" }, other);
  expect(await h.proofs.picture(other, older, "picture")).toBeUndefined();
  expect((await h.proofs.picture(h.session, photo, "picture"))?.bytes).toEqual(picture());
  expect((await h.proofs.picture(copy, photo, "picture"))?.bytes).toEqual(picture());
});

test.each([
  "new",
  "without links",
  "older",
  "older while back",
  "older after undo",
  "older again while back",
])("a copy keeps its proofs independently (%s)", async (when) => {
  const h = await open(when === "without links" ? undefined : 400);
  const photo = await h.shown({ picture: "a.png" });
  const pair = await h.shown({ before: "a.png", after: "b.png" });
  const video = Buffer.from("film");
  await h.film(h.recorded(video));
  const film = h.cards().at(-1)!.id;
  if (when === "without links") refuseLink();
  const session = finishAndCopy(h);
  const points = new PointStore(h.db);
  const at = h.cards(session)[0]!.seq;
  if (!when.startsWith("older"))
    expect((await h.proofs.picture(session, photo, "picture"))?.bytes).toEqual(picture());
  if (when.startsWith("older")) {
    rmSync(join(h.folder, session), { recursive: true, force: true });
    if (when === "older while back") points.leave(session, at);
    if (when === "older after undo" || when === "older again while back") {
      points.leave(session, at);
      points.comeBack(session, at, h.sessions);
      expect(h.cards(session)[0]!.state).toBe("gone");
      if (when === "older again while back") points.leave(session, at);
    }
  }
  h.proofs.start();
  onTestFinished(() => h.proofs.stop());
  expect((await h.proofs.picture(h.session, photo, "picture"))?.bytes).toEqual(picture());
  if (!when.endsWith("while back"))
    expect((await h.proofs.picture(session, photo, "picture"))?.bytes).toEqual(picture());
  h.proofs.removeSessions([h.session]);
  if (!when.endsWith("while back")) points.leave(session, at);
  points.comeBack(session, at, h.sessions);
  expect((await h.proofs.picture(session, photo, "picture"))?.bytes).toEqual(picture());
  expect((await h.proofs.picture(session, pair, "before"))?.bytes).toEqual(picture());
  expect((await h.proofs.picture(session, pair, "after"))?.bytes).toEqual(picture(50));
  expect((await h.proofs.picture(session, film, "picture"))?.bytes).toEqual(picture());
  expect(Buffer.from(await h.proofs.readVideo(session, film, 0, 4))).toEqual(video);
});

test.each(["missing", "short"])("a %s video is no longer kept", async (when) => {
  const h = await open();
  await h.film(h.recorded(Buffer.from("film")));
  const id = h.cards()[0]!.id;
  const path = join(h.folder, h.session, id, "video");
  if (when === "missing") rmSync(path);
  else writeFileSync(path, "");
  await expect(h.proofs.readVideo(h.session, id, 0, 4)).rejects.toMatchObject({
    code: errorCode.notFound,
    message: "This video is not kept any more.",
  });
  const points = new PointStore(h.db);
  const at = h.cards()[0]!.seq;
  points.leave(h.session, at);
  points.comeBack(h.session, at, h.sessions);
  expect(h.cards()[0]!.state).toBe("gone");
});

const synced = vi.hoisted(() => new Array<number>());
vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  return {
    ...fs,
    fsyncSync(fd: number) {
      fs.fsyncSync(fd);
      synced.push(fs.fstatSync(fd).ino);
    },
    linkSync: vi.fn(fs.linkSync),
  };
});

test("proofs wait for the files and folders before showing the card", async () => {
  const h = await open();
  synced.length = 0;
  const session = join(h.folder, h.session);
  const photo = join(session, await h.shown({ picture: "a.png" }));
  const inode = (path: string) => statSync(path).ino;
  expect(synced).toEqual(
    [join(photo, "picture"), photo, session, h.folder, join(h.folder, "..")].map(inode),
  );
  synced.length = 0;
  await h.film(h.recorded(Buffer.from("film")));
  const film = join(session, h.cards().at(-1)!.id);
  expect(synced).toEqual(
    [join(film, "video"), join(film, "picture"), film, session, h.folder, join(h.folder, "..")].map(
      inode,
    ),
  );
});
