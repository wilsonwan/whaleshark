import { renameSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { errorCode, linkedFileReadFeature, maxFilePageBytes } from "@whaleshark/protocol";
import { expect, it, vi, onTestFinished } from "vite-plus/test";
import { SessionStore } from "./session-store.ts";
import { sessionFileAccess } from "./server.ts";
import { memoryDatabase, setupConnection, setupHandlers } from "./test-connection.ts";
import { readLinked } from "./files-linked.ts";
import { useHarness, type HarnessOptions } from "./files-test-support.ts";

const harness = useHarness();

function report(options?: HarnessOptions) {
  const h = harness(options);
  const path = join(h.root, "reports", "review.txt");
  h.write("../reports/review.txt", "report");
  const answer = { kind: "agent", streaming: false, text: path };
  const items = {
    item: (session: string, id: string) =>
      session === "p" && id === "reply"
        ? { seq: 1, rev: 1, id, open: false, body: JSON.stringify(answer) }
        : undefined,
  };
  const call = {
    features: [linkedFileReadFeature],
    canReadFiles: (session: string): boolean => session === "p",
  };
  const params = { session: "p", item: "reply", path };
  const read = (extra: Partial<typeof params> & { known?: string; offset?: number } = {}) =>
    readLinked(h.files, items, { ...params, ...extra }, call);
  return { h, answer, call, path, read };
}
const missing = { code: errorCode.notFound };

it("reads one decoded destination and checks the answer and the version again for every page", async () => {
  const { h, answer, path, read } = report();
  const name = path.replace("review", "my review");
  writeFileSync(name, "x".repeat(maxFilePageBytes) + "end");
  answer.text = "[report](file://" + name.replace(" ", "%20") + "#L12)";
  const first = await read({ path: name });
  expect(first.next).toBe(maxFilePageBytes);
  expect((await read({ path: name, offset: first.next! })).content).toEqual({
    kind: "text",
    text: "end",
  });
  expect((await read({ path: name, known: first.version })).content.kind).toBe("unchanged");
  writeFileSync(name, "different report");
  expect((await read({ path: name, known: first.version })).version).not.toBe(first.version);
  answer.text = "done";
  await expect(read({ path: name, offset: first.next! })).rejects.toMatchObject(missing);
  expect(h.logs.join("")).not.toContain(name);
});

it("accepts plain and code names with line numbers", async () => {
  const { answer, path, read } = report();
  for (const text of [
    "See " + path + ":12.",
    "See `" + path + "#L3`",
    "[Read it][report]\n\n[report]: <" + path + ">",
    "[Review](" + path + ':2 "Report")',
    "See **" + path + "**.",
    "See ~~" + path + "~~.",
    "See <file://" + path + ">.",
  ]) {
    answer.text = text;
    expect((await read()).content).toEqual({ kind: "text", text: "report" });
  }
});

it("rejects other items, sessions, captions, neighbours and restricted readers before probing", async () => {
  const probe = vi.fn();
  const { h, answer, call, path, read } = report({
    system: (base) => ({
      ...base,
      lstat: (p) => {
        probe();
        return base.lstat(p);
      },
    }),
  });
  h.write("../reports/other.txt");
  await expect(read({ path: join(h.root, "reports/other.txt") })).rejects.toMatchObject(missing);
  await expect(read({ item: "other" })).rejects.toMatchObject(missing);
  call.canReadFiles = () => true;
  await expect(read({ session: "other" })).rejects.toMatchObject(missing);
  for (const text of [
    path + ".bak",
    "review.txt",
    "[See " + path + "](other.txt)",
    "[" + path + "](https://example.org)",
    "https://example.org" + path,
    "[`" + path + "`](elsewhere.md)",
    "[Review](other.md '" + path + "')",
    "![image](" + path + ")",
    "```text\n" + path + "\n```",
    "`[caption](" + path + ")`",
    "[unused]: " + path,
    "    " + path,
    "$x + " + path + " = y$",
    "[**" + path + "**][other]\n\n[other]: other.md",
  ]) {
    answer.text = text;
    await expect(read()).rejects.toMatchObject(missing);
  }
  answer.text = path;
  answer.kind = "notice";
  await expect(read()).rejects.toMatchObject(missing);
  answer.kind = "agent";
  answer.streaming = true;
  await expect(read()).rejects.toMatchObject(missing);
  answer.streaming = false;
  call.canReadFiles = () => false;
  await expect(read()).rejects.toMatchObject(missing);
  call.features = [];
  call.canReadFiles = () => true;
  await expect(read()).rejects.toMatchObject(missing);
  expect(probe).not.toHaveBeenCalled();
});

it("refuses traversal, private paths, folders, special files and links at either level", async () => {
  const { h, answer, path, read } = report();
  h.write("inside.txt");
  h.write("../data/private.txt");
  h.write("../.git/config");
  symlinkSync(path, join(h.root, "link"));
  symlinkSync(join(h.root, "reports"), join(h.root, "alias"));
  for (const name of [
    "project/inside.txt",
    "reports/../reports/review.txt",
    "data/private.txt",
    ".git/config",
    "reports",
    "link",
    "alias/review.txt",
    "missing",
  ]) {
    answer.text = h.root + "/" + name;
    await expect(read({ path: answer.text })).rejects.toMatchObject(missing);
  }
  answer.text = "/dev/null";
  await expect(read({ path: answer.text })).rejects.toMatchObject(missing);
});

it("checks the opened handle before reading from a swapped parent", async () => {
  const bytes = vi.fn(async () => 0);
  const { read } = report({
    system: (base, root) => ({
      ...base,
      async open(p) {
        renameSync(join(root, "reports"), join(root, "moved"));
        symlinkSync(join(root, "moved"), join(root, "reports"));
        const file = await base.open(p);
        return { ...file, read: bytes };
      },
    }),
  });
  await expect(read()).rejects.toMatchObject(missing);
  expect(bytes).not.toHaveBeenCalled();
});

function storedReport() {
  const reportFile = report();
  const db = memoryDatabase();
  db.prepare("INSERT INTO projects (id,name,path) VALUES ('project','Reports',?)").run(
    reportFile.h.project,
  );
  db.prepare(
    "INSERT INTO sessions (id,project_id,agent,title,state,created,last_activity,seq) VALUES ('p','project','example','Review','idle',1,1,1)",
  ).run();
  return { ...reportFile, db, store: new SessionStore(db) };
}

it("uses the stored session and completed timeline item on each request", async () => {
  const { h, answer, path, call, db, store } = storedReport();
  onTestFinished(() => db.close());
  const params = { session: "p", item: "answer", path };
  const item = { seq: 1, rev: 1, id: params.item, open: true, body: JSON.stringify(answer) };
  store.insertItem("p", item);
  const read = () => readLinked(h.files, store, params, call);
  await expect(read()).rejects.toMatchObject(missing);
  store.updateItem("p", { ...item, open: false, rev: 2 });
  expect((await read()).content).toEqual({ kind: "text", text: "report" });
  await expect(
    readLinked(h.files, store, params, { features: call.features }),
  ).rejects.toMatchObject(missing);
  store.updateItem("p", {
    ...item,
    open: false,
    rev: 3,
    body: JSON.stringify({ ...answer, text: "Finished." }),
  });
  await expect(read()).rejects.toMatchObject(missing);
});

it("fails closed if the last component changes to a link or the handle cannot be verified", async () => {
  const changed = report({
    system: (base) => ({
      ...base,
      async open(path) {
        const moved = path.toString() + ".moved";
        renameSync(path, moved);
        symlinkSync(moved, path);
        return base.open(path);
      },
    }),
  });
  await expect(changed.read()).rejects.toMatchObject(missing);
  const bytes = vi.fn(async () => 0);
  const close = vi.fn();
  const unknown = report({
    system: (base) => ({
      ...base,
      async open(path) {
        const handle = await base.open(path);
        return {
          ...handle,
          read: bytes,
          realPath: async () => {
            throw new Error("Cannot resolve " + path.toString());
          },
          close: async () => {
            close();
            await handle.close();
          },
        };
      },
    }),
  });
  await expect(unknown.read()).rejects.toMatchObject(missing);
  expect(bytes).not.toHaveBeenCalled();
  expect(close).toHaveBeenCalledTimes(1);
  expect(unknown.h.logs.join("")).not.toContain(unknown.path);
});

it("reads a report after archiving the session and restarting the server", async () => {
  const { h, answer, path, db, store } = storedReport();
  store.insertItem("p", { id: "reply", seq: 1, rev: 1, open: false, body: JSON.stringify(answer) });
  const stops: (() => Promise<void>)[] = [];
  const start = () => {
    const handlers = setupHandlers({
      db,
      home: join(h.root, "home"),
      dataDir: join(h.root, "data"),
      onStop: (close) => stops.push(close),
    });
    const peer = setupConnection({ handlers, canReadFiles: sessionFileAccess(db) });
    peer.hello([linkedFileReadFeature]);
    return peer;
  };
  let peer = start();
  const stop = async () => {
    peer.connection.closed();
    await Promise.all(stops.splice(0).map((close) => close()));
  };
  onTestFinished(async () => {
    await stop();
    db.close();
  });
  peer.request(1, "sessions.archive", { session: "p", archived: true });
  expect((await peer.reply(1)).error).toBeUndefined();
  await stop();
  peer = start();
  expect(store.session("p")?.archivedAt).toBeTypeOf("number");
  peer.request(2, "files.readLinked", { session: "p", item: "reply", path });
  expect(await peer.reply(2)).toMatchObject({
    result: { content: { kind: "text", text: "report" } },
  });
});

it("requires the connection's file permission as well as the negotiated feature", async () => {
  const { h, answer, path, db, store } = storedReport();
  const stops: (() => Promise<void>)[] = [];
  const handlers = setupHandlers({
    db,
    home: join(h.root, "home"),
    dataDir: join(h.root, "data"),
    onStop: (close) => stops.push(close),
  });
  store.insertItem("p", { id: "reply", seq: 1, rev: 1, open: false, body: JSON.stringify(answer) });
  let permission = false;
  const peer = setupConnection({
    handlers,
    canReadFiles: (session) => session === "p" && permission,
  });
  onTestFinished(async () => {
    peer.connection.closed();
    await Promise.all(stops.map((stop) => stop()));
    db.close();
  });
  peer.hello([linkedFileReadFeature]);
  const request = (id: number) => {
    peer.request(id, "files.readLinked", { session: "p", item: "reply", path });
    return peer.reply(id);
  };
  expect((await request(1)).error).toMatchObject(missing);
  permission = true;
  expect(await request(2)).toMatchObject({ result: { content: { kind: "text", text: "report" } } });
  permission = false;
  expect((await request(3)).error).toMatchObject(missing);
});
