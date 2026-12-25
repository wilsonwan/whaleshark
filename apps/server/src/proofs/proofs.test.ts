import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, onTestFinished, test } from "vite-plus/test";
import { errorCode } from "@whaleshark/protocol";
import { MethodError } from "../method-error.ts";
import { deleteProjectRecords } from "../project-records.ts";
import { testPages } from "../test-sessions.ts";
import { projectId, setup } from "../tools/test-secrets.ts";

const hour = 60 * 60_000;
const about = { title: "The empty list", recommend: "Take it: the list says what to do." };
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
    pages: { ...testPages, dataDir, readPicture, ...(proofBytes && { proofBytes }) },
  });
  const { proofs } = h.sessions;
  const session = await h.started();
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
  return { ...h, proofs, session, files, show, shown, cards, folder, kept };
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
  expect(h.proofs.picture(h.session, id, "before")).toEqual(picture());
  expect(h.proofs.picture(h.session, id, "after")).toEqual(picture(50));
  expect(h.proofs.picture(h.session, id, "picture")).toBeUndefined();
  const folder = join(h.folder, h.session, id);
  expect(statSync(folder).mode & 0o777).toBe(0o700);
  expect(statSync(join(folder, "before")).mode & 0o777).toBe(0o600);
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
      error: expect.stringContaining("exactly one of picture"),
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
  expect(h.proofs.picture(await h.started(), id, "picture")).toBeUndefined();
  expect(h.proofs.picture(h.session, `../${h.session}/${id}`, "picture")).toBeUndefined();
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
  expect(h.proofs.picture(h.session, first, "picture")).toBeUndefined();
  h.files.set("big.png", picture(length * 2));
  expect(await h.show({ ...about, picture: "big.png" })).toEqual({
    error: "storage_full: There is no room for this proof.",
  });
  expect(h.kept().sort()).toEqual([second, third].sort());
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
