import { randomUUID } from "node:crypto";
import {
  existsSync,
  fstatSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  truncateSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { visualVariables } from "@whaleshark/protocol";
import { afterEach, expect, test, vi } from "vite-plus/test";
import { maxHeldArchived } from "../sessions.ts";
import { testPages } from "../test-sessions.ts";
import { listed } from "../tools/catalogue.ts";
import { catalogueOf, findMatches } from "../tools/find-tools.ts";
import { firstTools } from "../tools/first-tools.ts";
import { projectId, setup, tick } from "../tools/test-secrets.ts";
import { agentClosedText, stoppingText } from "../tools/calls.ts";
import type { PageStorage } from "./pages.ts";

vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  return {
    ...fs,
    fstatSync: vi.fn(fs.fstatSync),
    readSync: vi.fn(fs.readSync),
    renameSync: vi.fn(fs.renameSync),
  };
});

function delayedRead() {
  let resolve!: (html: string) => void;
  const promise = new Promise<string>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const roots: string[] = [];
afterEach(() => {
  vi.clearAllMocks();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const input = { title: "Sample title", html: "abc" };
const full = { error: "storage_full: Pages on this machine are using their 512 MiB." };
const limited = {
  error: "limit_reached: This session already shows 50 pages. Replace one instead.",
};

async function open(options: Partial<PageStorage> = {}) {
  const dataDir = mkdtempSync(join(tmpdir(), "ws-pg-"));
  roots.push(dataDir);
  const folder = join(dataDir, "pages");
  const context = setup({ pages: { ...testPages, dataDir, ...options } });
  const { sessions, call, items } = context;
  const { pages } = sessions;
  const session = await context.started();
  const list = (id = session) => pages.list({ session: id }).pages;
  const read = (page: string, id = session) => pages.read({ session: id, page });
  const pageItems = (id = session) => items(id).filter((item) => item.kind === "page");
  const show = (args: unknown, id = session) => call(id, "show_page", args).result;
  const add = async (args: unknown = input, id = session) => {
    const result = await show(args, id);
    if (!("text" in result)) throw new Error(JSON.stringify(result));
    expect(Buffer.byteLength(result.text)).toBeLessThan(640);
    return JSON.parse(result.text) as {
      page: string;
      title: string;
      size: number;
      replaced: boolean;
    };
  };
  const files = () =>
    readdirSync(folder)
      .sort()
      .map((name) => join(folder, name));
  return { ...context, folder, dataDir, session, pages, show, add, list, read, pageItems, files };
}

test("show_page is in the core, says what a visual is for and is usable between turns", async () => {
  const catalogue = catalogueOf(firstTools());
  const entry = catalogue.entries.get("show_page")!;
  expect(entry).toMatchObject({ area: "messages", core: true, needsTurn: false, askFirst: false });
  for (const phrase of [
    "inside your reply, on desktop and phone",
    "Scripts run on both",
    "clickable prototype",
    "design options side by side",
    "Plain text is better",
    "do not repeat it",
    "data:",
    "no network",
    "links do nothing",
    "no page background, outer margin or card",
    "light and dark",
    "340 to 760 px",
    "44 px",
    "never need hover",
    "window height",
    "Over 400 px",
    "Look once at a layout with check_page",
    "replace",
  ])
    expect(entry.description).toContain(phrase);
  const named = entry.description.match(/--[a-z]+(?:-[a-z0-9]+)*/g);
  const spelled = visualVariables.filter((name) => !/^--chart-[2-5]$/.test(name));
  expect(named).toEqual(spelled);
  const fields = listed(entry).inputSchema.properties as Record<string, { description: string }>;
  expect(fields.html!.description).toContain("256 KiB");
  expect(fields.path!.description).toContain("4 MiB");
  const h = await open();
  h.report({ type: "turn-ended", outcome: "done" });
  expect(await h.add()).toMatchObject({ title: input.title, size: 3, replaced: false });
});

test.each(["prototype", "chart", "mock-up", "diagram", "visual"])(
  "show_page is the first tool found by %s",
  (query) => {
    expect(findMatches(query, firstTools()).names[0]).toBe("show_page");
  },
);

test("the tool checks the exact byte, character and id bounds before writing", async () => {
  const paths: string[] = [];
  const h = await open({
    readPage: async (_, path) => {
      paths.push(path);
      return "from disk";
    },
  });
  const title = "🐋".repeat(120);
  const html = "é".repeat(98304);
  const path = "é".repeat(2045) + "a.html";
  for (const args of [
    { title },
    { ...input, path },
    { ...input, title: "" },
    { ...input, title: title + "a" },
    { ...input, title: "line\nbreak" },
    { ...input, html: "" },
    { ...input, html: html + "x" },
    { ...input, html: "a\0b" },
    { ...input, html: "\u0080" },
    { ...input, html: "\ud800" },
    { title, path: "" },
    { title, path: "b" + path },
    { title, path: "a\0.html" },
    { title, path: "\ud800.html" },
    ...["", "../x", "a/b", "a\\b", "é", "a".repeat(65)].map((replace) => ({ ...input, replace })),
  ]) {
    expect(await h.show(args)).toEqual({
      error: expect.stringMatching(/^invalid_params: [^\r\n]{1,200}$/),
    });
  }
  expect(paths).toEqual([]);
  expect(existsSync(h.folder)).toBe(false);
  expect(await h.show({ ...input, replace: "X".repeat(64) })).toMatchObject({
    error: expect.stringMatching(/^not_found:/),
  });
  expect(await h.add({ title, html })).toMatchObject({ title, size: 196608 });
  expect(await h.add({ title, path })).toMatchObject({ title, size: 9 });
  expect(paths).toEqual([path]);
});

test("the eleventh call in a rolling minute is refused per session, including replacements", async () => {
  const h = await open();
  const { page } = await h.add();
  h.clock.advance(1);
  for (let i = 1; i < 10; i++) await h.add({ ...input, replace: page });
  h.clock.advance(59998);
  const refused = { error: "rate_limited: At most 10 pages a minute." };
  expect(await h.show(input)).toEqual(refused);
  const other = await h.started();
  await h.add(input, other);
  h.clock.advance(1);
  await h.add();
  expect(await h.show(input)).toEqual(refused);
  expect(h.list()).toHaveLength(2);
});

test("page calls expire without another call and release their timers with the session", async () => {
  const h = await open();
  const before = h.clock.pending;
  const clear = vi.spyOn(h.clock, "clearTimeout");
  await h.add();
  expect(h.clock.pending).toBe(before + 1);
  h.clock.advance(60_000);
  expect(h.clock.pending).toBe(before);
  for (let i = 0; i < 10; i++) await h.add();
  expect(clear).not.toHaveBeenCalled();
  h.clock.jump(60_000);
  await h.add();
  expect(h.clock.pending).toBe(before + 1);
  await h.sessions.close();
  expect(h.clock.pending).toBe(0);
});

test("evicting an archived session releases its page timers", async () => {
  const h = await open();
  const before = h.clock.pending;
  for (let i = 0; i <= maxHeldArchived; i++) {
    const { id } = h.sessions.start({ project: projectId, agent: "test" }).session;
    if (i === 0) {
      await h.sessions.showPage(id, input, new AbortController().signal);
      expect(h.clock.pending).toBe(before + 1);
    }
    await h.sessions.archive({ session: id, archived: true });
  }
  expect(h.clock.pending).toBe(before);
});

test("concurrent shows stop at 50, with room to replace the first in place", async () => {
  const h = await open();
  const { page } = await h.add();
  const [first] = h.pageItems();
  for (let i = 1; i < 49; i++) {
    if (i % 10 === 0) h.clock.advance(60_000);
    await h.add();
  }
  h.clock.advance(60_000);
  const results = await Promise.all([h.show(input), h.show(input)]);
  expect(results).toContainEqual(limited);
  expect(results.filter((r) => "text" in r)).toHaveLength(1);
  const html = "<script>fetch('/')</script>\t\r\n🐋";
  const size = Buffer.byteLength(html);
  const title = "New title";
  expect(await h.add({ title, html, replace: page })).toEqual({
    page,
    title,
    size,
    replaced: true,
    version: 2,
  });
  expect(await h.show(input)).toEqual(limited);
  expect(h.list()).toHaveLength(50);
  expect(h.files()).toHaveLength(51);
  expect(h.pageItems()).toHaveLength(50);
  expect(h.pageItems()[0]).toMatchObject({
    ...first,
    title,
    size,
    rev: expect.any(Number),
    version: 2,
    versions: 2,
  });
  expect(h.pageItems()[0]!.rev).toBeGreaterThan(first!.rev);
  expect(h.read(page)).toEqual({
    page: {
      ...h.list().at(-1),
      id: page,
      title,
      size,
      createdAt: first!.time,
      updatedAt: h.clock.now(),
    },
    html,
  });
  const other = await h.started();
  expect(await h.show({ ...input, replace: page }, other)).toEqual({
    error: expect.stringMatching(/^not_found:/),
  });
  expect(() => h.read(page, other)).toThrow(expect.objectContaining({ code: "not_found" }));
  expect(h.read(page).html).toBe(html);
});

test("the machine default accepts exactly 512 MiB, then refuses one byte more", async () => {
  const h = await open();
  await h.add();
  h.db.exec("UPDATE pages SET size = 536870911");
  await h.add({ ...input, html: "x" });
  expect(await h.show({ ...input, html: "y" })).toEqual(full);
  expect(h.files()).toHaveLength(2);
});

test("make room by last change in archived sessions only, and only when enough can go", async () => {
  const h = await open({ storeBytes: 10 });
  const { page: first } = await h.add();
  h.clock.advance(1);
  const { page: second } = await h.add();
  h.clock.advance(1);
  await h.add({ ...input, replace: first });
  const before = h.pageItems()[1]!;
  const other = await h.started();
  const { page: active } = await h.add({ ...input, html: "abcd" }, other);
  const names = h.files();
  expect(await h.show(input, other)).toEqual(full);
  h.opened[0]!.options.report({ type: "turn-ended", outcome: "done" });
  await h.sessions.archive({ session: h.session, archived: true });
  expect(h.read(second).html).toBe("abc");
  expect(await h.show({ ...input, html: "1234567" }, other)).toEqual(full);
  expect(h.files()).toEqual(names);
  await h.add(input, other);
  expect(h.list().map(({ id, removed }) => [id, removed])).toEqual([
    [second, true],
    [first, false],
  ]);
  expect(h.pageItems()[1]).toMatchObject({ ...before, removed: true, rev: expect.any(Number) });
  expect(h.pageItems()[1]!.rev).toBeGreaterThan(before.rev);
  expect(() => h.read(second)).toThrow(
    expect.objectContaining({
      code: "page_removed",
      message: "This page was removed to make room.",
    }),
  );
  expect(h.files()).toHaveLength(3);
  expect(h.read(first).html).toBe("abc");
  expect(h.read(active, other).html).toBe("abcd");
  expect(await h.show({ ...input, html: "1234" }, other)).toEqual(full);
  expect(h.logs.filter((line) => line.includes(second))).toEqual([
    "Showed page " + second + " in session " + h.session + ", 3 bytes",
    "Removed page " + second + " in session " + h.session + ", 3 bytes",
  ]);
  expect(h.logs.join("\n")).not.toContain(input.title);
  expect(h.published.some((text) => text.includes(second) && text.includes('"removed":true'))).toBe(
    true,
  );
  await h.sessions.archive({ session: h.session, archived: false });
  const revived = await h.sessions.showPage(
    h.session,
    { ...input, replace: second },
    new AbortController().signal,
  );
  expect(revived).toEqual(full);
});

test("a page is renamed before insert, a failed replacement preserves the old file and row", async () => {
  const h = await open();
  h.db.function("see_file", (file) => readFileSync(join(h.folder, String(file)), "utf8"));
  h.db.exec(
    "CREATE TRIGGER written BEFORE INSERT ON pages WHEN see_file(NEW.file) != 'abc' BEGIN SELECT RAISE(ABORT,'wrong content'); END",
  );
  const { page } = await h.add();
  expect(renameSync).toHaveBeenCalledWith(
    expect.stringMatching(/\.part$/),
    expect.stringMatching(/\/[a-f0-9-]{36}$/),
  );
  const [file] = h.files();
  expect(statSync(h.folder).mode & 0o777).toBe(0o700);
  expect(statSync(file!).mode & 0o777).toBe(0o600);
  expect(await h.show({ ...input, html: "bad", replace: page })).toHaveProperty("error");
  expect(h.failed).toHaveLength(1);
  expect(h.files()).toEqual([file]);
  expect(h.read(page).html).toBe("abc");
});

test("a write failure leaves no partial file and removes no archived page", async () => {
  const h = await open({ storeBytes: 3 });
  const { page } = await h.add();
  h.report({ type: "turn-ended", outcome: "done" });
  await h.sessions.archive({ session: h.session, archived: true });
  const other = await h.started();
  vi.mocked(renameSync).mockImplementationOnce(() => {
    throw new Error("failed");
  });
  expect(await h.show(input, other)).toMatchObject({
    error: expect.stringMatching(/^storage_full:/),
  });
  expect(h.files()).toHaveLength(1);
  expect(h.read(page).html).toBe("abc");
  expect(h.list(other)).toEqual([]);
});

test("the hourly prune drops partials, stray files and the file of a deleted session, then stops", async () => {
  const h = await open();
  h.pages.start();
  await h.add();
  writeFileSync(join(h.folder, randomUUID() + ".part"), "partial");
  h.clock.advance(3_600_000 - 1);
  expect(h.files()).toHaveLength(2);
  h.clock.advance(1);
  expect(h.files()).toHaveLength(1);
  h.db.exec("DELETE FROM timeline_items; DELETE FROM sessions");
  expect(h.db.prepare("SELECT * FROM pages").all()).toEqual([]);
  h.clock.advance(3_600_000);
  expect(h.files()).toEqual([]);
  h.pages.stop();
  writeFileSync(join(h.folder, randomUUID()), "stray");
  h.clock.advance(3_600_000);
  expect(h.files()).toHaveLength(1);
});

test("pruning enforces the machine limit across archived sessions", async () => {
  const h = await open({ storeBytes: 6 });
  for (const [index, session] of [h.session, await h.started()].entries()) {
    await h.add(input, session);
    h.opened[index]!.options.report({ type: "turn-ended", outcome: "done" });
    await h.sessions.archive({ session, archived: true });
  }
  h.db.exec("UPDATE pages SET size=7");
  h.pages.start();
  expect(h.files()).toEqual([]);
  expect(h.db.prepare("SELECT removed FROM pages").all()).toEqual([{ removed: 1 }, { removed: 1 }]);
});

test("missing, oversized, corrupt and linked files give a plain error without reading outside", async () => {
  const h = await open();
  const { page } = await h.add();
  const file = h.files()[0]!;
  const outside = join(h.dataDir, "other");
  const denied = () =>
    expect(() => h.read(page)).toThrow(
      expect.objectContaining({ code: "not_found", message: "The page file could not be read." }),
    );
  writeFileSync(file, Buffer.from([255, 255, 255]));
  denied();
  writeFileSync(file, "a\0b");
  denied();
  vi.mocked(readSync).mockClear();
  truncateSync(file, 4 * 1024 * 1024 + 1);
  denied();
  h.db.exec("UPDATE pages SET size=4194305");
  denied();
  expect(readSync).not.toHaveBeenCalled();
  h.db.exec("UPDATE pages SET size=3");
  writeFileSync(file, "abc");
  vi.mocked(readSync).mockReturnValueOnce(0);
  denied();
  expect(h.read(page).html).toBe("abc");
  unlinkSync(file);
  denied();
  writeFileSync(outside, "new");
  symlinkSync(outside, file);
  denied();
  unlinkSync(file);
  linkSync(outside, file);
  denied();
  unlinkSync(file);
  mkdirSync(file);
  const directory = statSync(file);
  vi.mocked(fstatSync).mockReturnValueOnce(Object.assign(directory, { nlink: 1 }));
  h.db.prepare("UPDATE pages SET size=?").run(directory.size);
  vi.mocked(readSync).mockClear();
  denied();
  expect(readSync).not.toHaveBeenCalled();
  h.db.exec("UPDATE pages SET size=3");
  rmSync(file, { recursive: true });
  writeFileSync(file, "old");
  renameSync(h.folder, h.folder + "-other");
  symlinkSync(h.folder + "-other", h.folder);
  denied();
  expect(await h.show(input)).toMatchObject({ error: expect.stringMatching(/^storage_full:/) });
  expect(readFileSync(outside, "utf8")).toBe("new");
});

test("a later secret leaves earlier pages alone and an expansion over 4 MiB writes nothing", async () => {
  const value = "abcd";
  const h = await open({ readPage: async () => "x".repeat(4194300) + value });
  const { page } = await h.add({ title: "one" + value, html: value });
  const asking = await h.ask(h.session);
  h.answer(h.session, h.openRequest(h.session), { kind: "secret", value });
  await asking.result;
  expect(await h.show({ title: "large", path: "large.html" })).toEqual({
    error: "invalid_params: A page is at most 4 MiB.",
  });
  expect(h.files()).toHaveLength(1);
  expect(h.read(page)).toMatchObject({ page: { title: "one" + value }, html: value });
  const expanded = await h.add({ title: value.repeat(30), html: value });
  expect(expanded.title).toBe("[secret]".repeat(15));
  expect(h.read(expanded.page)).toMatchObject({ page: { size: 8 }, html: "[secret]" });
});

test("a title ends before a partial mark and stays unchanged on a second scrub", async () => {
  const h = await open();
  for (const value of ["aaaa", "xxxx["]) {
    const asking = await h.ask(h.session);
    h.answer(h.session, h.openRequest(h.session), { kind: "secret", value });
    await asking.result;
  }
  const prefix = "🐋".repeat(113);
  expect((await h.add({ ...input, title: prefix + "aaaa" })).title).toBe(prefix);
  expect((await h.add({ ...input, title: "xxxxaaaa" })).title).toBe("[secret]");
  expect(h.pageItems()).toMatchObject([{ title: prefix }, { title: "[secret]" }]);
});

test.each(["stop", "archive", "delete"])(
  "a deferred file read cannot publish after %s",
  async (action) => {
    const pending = delayedRead();
    const h = await open({ readPage: () => pending.promise });
    h.report({ type: "turn-ended", outcome: "done" });
    const result = h.show({ title: "Late", path: "x.htm" });
    await tick();
    if (action === "archive") await h.sessions.archive({ session: h.session, archived: true });
    else if (action === "stop") h.stopTools();
    else h.db.exec("DELETE FROM timeline_items; DELETE FROM sessions");
    pending.resolve("late");
    const error =
      action === "stop"
        ? stoppingText
        : action === "archive"
          ? agentClosedText
          : expect.stringMatching(/^not_found:/);
    expect(await result).toEqual({ error });
    await tick();
    expect(existsSync(h.folder)).toBe(false);
    expect(h.logs.filter((line) => line.includes("show_page,"))).toHaveLength(1);
  },
);

test("a reader gets one whole revision while two replacements are in flight", async () => {
  const pending = delayedRead();
  const h = await open({ readPage: () => pending.promise });
  const { page } = await h.add();
  const later = h.add({ title: "Later", path: "later.html", replace: page });
  await tick();
  await h.add({ title: "Earlier", html: "first", replace: page });
  expect(h.read(page)).toMatchObject({ page: { title: "Earlier", size: 5 }, html: "first" });
  pending.resolve("last");
  await later;
  expect(h.read(page)).toMatchObject({ page: { title: "Later", size: 4 }, html: "last" });
  expect(h.files()).toHaveLength(3);
  expect(h.pageItems()).toHaveLength(1);
});

test("a replacement pays for the difference, keeping the original if the extra byte will not fit", async () => {
  const h = await open({ storeBytes: 4 });
  const { page } = await h.add();
  await h.add({ ...input, html: "1234", replace: page });
  expect(await h.show({ ...input, html: "12345", replace: page })).toEqual(full);
  expect(h.read(page).html).toBe("1234");
  expect(h.files()).toHaveLength(1);
  expect(h.logs.filter((line) => line.includes("Replaced page"))).toEqual([
    "Replaced page " + page + " in session " + h.session + ", 4 bytes",
  ]);
});

test("an archived session refuses a late show even before the call is cancelled", async () => {
  const pending = delayedRead();
  const h = await open({ readPage: () => pending.promise });
  const result = h.sessions.showPage(
    h.session,
    { title: "Late", path: "x.html" },
    new AbortController().signal,
  );
  h.report({ type: "turn-ended", outcome: "done" });
  await h.sessions.archive({ session: h.session, archived: true });
  pending.resolve("late");
  expect(await result).toMatchObject({ error: expect.stringMatching(/^not_found:/) });
  expect(h.list()).toEqual([]);
  expect(existsSync(h.folder)).toBe(false);
});

test("the adapter cannot report its own page item or change the server's page id through scrubbing", async () => {
  const h = await open();
  h.report({
    type: "item-added",
    key: "page",
    content: { kind: "page", page: "fake", title: "Fake", size: 1, removed: false },
  });
  const { page } = await h.add();
  const asking = await h.ask(h.session);
  h.answer(h.session, h.openRequest(h.session), { kind: "secret", value: page });
  await asking.result;
  await h.add({ ...input, replace: page });
  expect(h.pageItems()).toMatchObject([{ page }]);
});

test("pages accept an empty HTML file and never prune a zero-byte page for space", async () => {
  const h = await open({ storeBytes: 3, readPage: async () => "" });
  const { page } = await h.add({ title: "Empty", path: "empty.htm" });
  expect(h.read(page).html).toBe("");
  await h.add();
  h.report({ type: "turn-ended", outcome: "done" });
  await h.sessions.archive({ session: h.session, archived: true });
  await h.add(input, await h.started());
  expect(h.read(page).html).toBe("");
});

test("a stored name must be an id, even when a relative path reaches a real page", async () => {
  const h = await open();
  const { page } = await h.add();
  const other = await h.started();
  const second = await h.add({ ...input, html: "new" }, other);
  h.db
    .prepare("UPDATE pages SET file = './' || (SELECT file FROM pages WHERE id=?) WHERE id=?")
    .run(second.page, page);
  expect(() => h.read(page)).toThrow(expect.objectContaining({ code: "not_found" }));
  await h.add({ ...input, replace: page });
  expect(h.read(second.page, other).html).toBe("new");
});

test("removed rows cost no storage and a replacement can bring their item back", async () => {
  const h = await open({ storeBytes: 5 });
  const { page } = await h.add();
  const [old] = h.files();
  h.report({ type: "turn-ended", outcome: "done" });
  await h.sessions.archive({ session: h.session, archived: true });
  const other = await h.started();
  await h.add(input, other);
  writeFileSync(old!, "stray");
  h.pages.start();
  expect(existsSync(old!)).toBe(false);
  await h.sessions.archive({ session: h.session, archived: false });
  const result = await h.sessions.showPage(
    h.session,
    { title: "Restored", html: "ok", replace: page },
    new AbortController().signal,
  );
  expect(result).toHaveProperty("text");
  expect(h.read(page)).toMatchObject({ page: { title: "Restored", removed: false }, html: "ok" });
  expect(h.pageItems()).toMatchObject([{ page, removed: false }]);
});

test("a copy of a session shows the pages of that one, which only that one can change", async () => {
  const { db, session, started, add, list, read, pages } = await open();
  const { page } = await add();
  const copy = await started();
  const copyOfCopy = await started();
  const other = await started();
  const from = db.prepare("UPDATE sessions SET copied_from = ? WHERE id = ?");
  from.run(session, copy);
  from.run(copy, copyOfCopy);
  expect(read(page, copyOfCopy)).toEqual(read(page));
  expect(pages.find(copy, page).id).toBe(page);
  expect(list(copy)).toEqual([]);
  expect(() => read(page, other)).toThrow("This session has no such page.");
  expect(() => pages.restore({ session: copy, page, version: 1 })).toThrow(
    "This session has no such page.",
  );
});

test("deleting a copy keeps its descendants linked to the original pages", async () => {
  const h = await open();
  const { page } = await h.add();
  h.report({ type: "turn-ended", outcome: "done" });
  const copy = await h.started();
  h.report({ type: "turn-ended", outcome: "done" });
  const last = await h.started();
  const from = h.db.prepare("UPDATE sessions SET copied_from = ? WHERE id = ?");
  from.run(h.session, copy);
  from.run(copy, last);
  await h.sessions.archive({ session: h.session, archived: true });
  await h.sessions.archive({ session: copy, archived: true });
  expect(() => h.sessions.deleteArchived(h.session)).toThrow("page");
  h.sessions.deleteArchived(copy);
  expect(h.read(page, last)).toEqual(h.read(page));
  expect(() => h.sessions.deleteArchived(h.session)).toThrow("page");
});
