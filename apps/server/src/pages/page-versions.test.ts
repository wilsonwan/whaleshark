import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vite-plus/test";
import { testPages } from "../test-sessions.ts";
import { deleteProjectRecords } from "../project-records.ts";
import { projectId, setup, tick } from "../tools/test-secrets.ts";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

async function open(storeBytes?: number) {
  const dataDir = mkdtempSync(join(tmpdir(), "ws-pv-"));
  roots.push(dataDir);
  const h = setup({ pages: { ...testPages, dataDir, storeBytes } });
  const session = await h.started();
  const { pages } = h.sessions;
  async function show(html: string, replace?: string, id = session) {
    h.clock.advance(60_000);
    const args = { title: `Title of ${html.slice(0, 9)}`, html, replace };
    const result = await h.call(id, "show_page", args).result;
    if (!("text" in result)) throw new Error("error" in result ? result.error : "unknown");
    return JSON.parse(result.text) as { page: string; version: number };
  }
  /** Shows a page and replaces it, once for each text. */
  async function made(texts: string[], id = session) {
    const { page } = await show(texts[0]!, undefined, id);
    for (const text of texts.slice(1)) await show(text, page, id);
    return page;
  }
  const html = (page: string, version?: number, id = session) =>
    pages.read({ session: id, page, version }).html;
  /** The versions that are kept, oldest first, with what they hold. */
  function kept(page: string, id = session) {
    const { version, versions } = pages.find(id, page);
    return Array.from({ length: versions! }, (_, index) => {
      const number = version! - versions! + 1 + index;
      return [number, html(page, number, id)];
    });
  }
  const restore = (page: string, version: number, id = session) =>
    pages.restore({ session: id, page, version }).page;
  const items = (id = session) => h.items(id).filter((item) => item.kind === "page");
  const files = () => readdirSync(join(dataDir, "pages")).length;
  const archive = (id = session) => h.sessions.archive({ session: id, archived: true });
  const end = (index = 0) =>
    h.opened[index]!.options.report({ type: "turn-ended", outcome: "done" });
  async function say(text: string) {
    h.sessions.send({ session, text });
    await tick();
    return h.opened[0]!.turns.at(-1)!;
  }
  return { ...h, session, pages, show, made, html, kept, restore, items, files, archive, end, say };
}

const notFound = expect.objectContaining({ code: "not_found" });

test("a replaced page keeps what it was, and the newest is what is read and listed", async () => {
  const h = await open();
  const page = await h.made(["one", "second", "third"]);
  expect(h.items()).toMatchObject([
    { page, title: "Title of third", size: 5, version: 3, versions: 3, removed: false },
  ]);
  expect(h.pages.list({ session: h.session }).pages).toHaveLength(1);
  expect(h.html(page)).toBe("third");
  expect(h.pages.read({ session: h.session, page, version: 2 })).toMatchObject({
    page: { id: page, title: "Title of second", size: 6, version: 2, versions: 3 },
    html: "second",
  });
  for (const version of [4, 100]) expect(() => h.html(page, version)).toThrow(notFound);
  expect(() => h.html(page, 1, "missing")).toThrow(notFound);
});

test("ten versions are kept, and the oldest goes with its file", async () => {
  const h = await open();
  const page = await h.made(Array.from({ length: 12 }, (_, index) => `v${index + 1}`));
  expect(h.kept(page)).toEqual(Array.from({ length: 10 }, (_, i) => [i + 3, `v${i + 3}`]));
  expect(h.items()).toMatchObject([{ version: 12, versions: 10 }]);
  expect(h.files()).toBe(10);
  expect(() => h.html(page, 2)).toThrow(notFound);
});

test("going back makes a new version and loses nothing, even with the most versions", async () => {
  const h = await open();
  const texts = Array.from({ length: 10 }, (_, index) => `v${index + 1}`);
  const page = await h.made(texts);
  expect(h.restore(page, 1)).toMatchObject({ title: "Title of v1", version: 11, versions: 10 });
  expect(h.kept(page).map(([, html]) => html)).toEqual([...texts.slice(1), "v1"]);
  expect(h.items()).toMatchObject([{ title: "Title of v1", version: 11, versions: 10 }]);
  const before = h.items()[0]!.rev;
  expect(h.restore(page, 11)).toMatchObject({ version: 11 });
  expect(h.items()[0]!.rev).toBe(before);
  expect(() => h.restore(page, 1)).toThrow(notFound);
  h.end();
  await h.archive();
  expect(() => h.restore(page, 5)).toThrow(expect.objectContaining({ code: "session_archived" }));
});

test("earlier versions make room before any page of an open session, the oldest first", async () => {
  const h = await open(12);
  const first = await h.made(["aaa", "bbb"]);
  const second = await h.made(["ccc", "ddd"]);
  await h.show("eeee", second);
  expect(h.kept(first)).toEqual([[2, "bbb"]]);
  expect(h.kept(second)).toEqual(
    [
      [1, "ccc"],
      [2, "ddd"],
      [3, "eeee"],
    ].slice(1),
  );
  expect(h.items()).toMatchObject([{ versions: 1 }, { versions: 2 }]);
  expect(h.files()).toBe(3);
});

test("a page can always be replaced by one of its size, though its earlier version may go", async () => {
  const h = await open(3);
  const page = await h.made(["aaa", "bbb"]);
  expect(h.kept(page)).toEqual([[2, "bbb"]]);
  await expect(h.show("cccc", page)).rejects.toThrow("storage_full");
  expect(h.kept(page)).toEqual([[2, "bbb"]]);
  expect(h.files()).toBe(1);
});

test("what an archived session holds goes first, each page's newest version last", async () => {
  const h = await open(12);
  const old = await h.made(["aaa", "bbb"]);
  const other = await h.started();
  const active = await h.made(["ccc", "ddd"], other);
  h.end();
  await h.archive();
  await h.show("eee", active, other);
  expect(h.kept(old)).toEqual([[2, "bbb"]]);
  expect(h.items()).toMatchObject([{ removed: false, version: 2, versions: 1 }]);
  await h.show("fff", active, other);
  expect(h.items()).toMatchObject([{ removed: true }]);
  expect(h.kept(active, other).map(([, html]) => html)).toEqual(["ccc", "ddd", "eee", "fff"]);
  expect(h.files()).toBe(4);
});

test("deleting a session deletes its versions, and the prune keeps those of the others", async () => {
  const h = await open();
  const other = await h.started();
  await h.made(["aaa", "bbb"]);
  const kept = await h.made(["ccc", "ddd"], other);
  h.pages.start();
  expect(h.files()).toBe(4);
  h.db.prepare("DELETE FROM timeline_items WHERE session_id = ?").run(h.session);
  h.db.prepare("DELETE FROM sessions WHERE id = ?").run(h.session);
  h.clock.advance(3_600_000);
  expect(h.files()).toBe(2);
  expect(h.kept(kept, other)).toHaveLength(2);
  h.pages.stop();
});

test("removing a project names the files of every version, for them to go too", async () => {
  const h = await open();
  await h.made(["aaa", "bbb", "ccc"]);
  h.pages.removeFiles(deleteProjectRecords(h.db, projectId, h.clock.now()).pages);
  expect(h.files()).toBe(0);
});

test("the person's next message tells the agent once that the person went back", async () => {
  const h = await open();
  const page = await h.made(["one", "second", "third"]);
  h.end();
  h.restore(page, 1);
  const told = await h.say("Make it blue");
  expect(told).toMatch(/^\[From Whaleshark, not written by the person: .*\]\n\nMake it blue$/);
  expect(told).toContain(
    `The person went back to version 1 of the visual "Title of one" (page ${page}). It is the newest again, as version 4.`,
  );
  expect(h.items().length).toBe(1);
  expect(h.requests(h.session)).toEqual([]);
  const users = h.sessions.fetch({ session: h.session }).items.filter((i) => i.kind === "user");
  expect(users.at(-1)).toMatchObject({ text: "Make it blue" });
  h.end();
  expect(await h.say("And now green")).toBe("And now green");
});

test("the agent is told again when its turn failed, and of a version it made without knowing", async () => {
  const h = await open();
  const page = await h.made(["one", "second"]);
  h.restore(page, 1);
  await h.show("fourth", page);
  h.end();
  const expected = "It became version 3, and you did not know that when you made version 4";
  expect(await h.say("First")).toContain(expected);
  h.opened[0]!.options.report({ type: "turn-ended", outcome: "failed", error: "No" });
  expect(await h.say("Second")).toContain(expected);
  h.end();
  expect(await h.say("Third")).toBe("Third");
});

test("a command goes without the note, which the message after it carries", async () => {
  const h = await open();
  const page = await h.made(["one", "second"]);
  h.end();
  h.restore(page, 1);
  expect(await h.say("/review")).toBe("/review");
  h.end();
  const long = "a".repeat(100_000);
  expect(await h.say(long)).toBe(long);
  h.end();
  expect(await h.say("Go on")).toContain("went back to version 1");
});

test("a message into a running turn carries the note, and only the first of them", async () => {
  const h = await open();
  const page = await h.made(["one", "second"]);
  h.restore(page, 1);
  const steer = (text: string) => h.sessions.send({ session: h.session, text, delivery: "steer" });
  steer("Bigger");
  steer("Smaller");
  await tick();
  const [first, second] = h.opened[0]!.steers;
  expect(first!.text).toMatch(/went back to version 1.*\]\n\nBigger$/);
  expect(second!.text).toBe("Smaller");
  h.opened[0]!.options.report({ type: "message-taken", key: first!.key });
  h.opened[0]!.options.report({ type: "message-taken", key: second!.key });
  h.end();
  expect(await h.say("Next")).toBe("Next");
});

test("read_page gives a version's HTML in parts", async () => {
  const h = await open();
  const html = '<p>🐋"é</p>\n'.repeat(2000);
  const page = await h.made([html, "short"]);
  const read = async (args: object) => {
    const result = await h.call(h.session, "read_page", { page, ...args }).result;
    if (!("text" in result)) throw new Error("error" in result ? result.error : "unknown");
    expect(Buffer.byteLength(result.text)).toBeLessThanOrEqual(8192);
    return JSON.parse(result.text) as { html: string; next: number | null; version: number };
  };
  expect(await read({})).toMatchObject({ html: "short", version: 2, next: null });
  let whole = "";
  let from: number | null = 0;
  while (from !== null) {
    const part = await read({ version: 1, from });
    expect(part.html).not.toBe("");
    whole += part.html;
    from = part.next;
  }
  expect(whole).toBe(html);
  await expect(read({ version: 3 })).rejects.toThrow("not_found");
});
