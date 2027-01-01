import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setImmediate, setTimeout } from "node:timers/promises";
import { zstdCompressSync } from "node:zlib";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { NativeHistory } from "./native.ts";
import { NativeCache, usageCacheName } from "./native-cache.ts";
import { UsageLog } from "./native-log.ts";
import { saveWork, savedPlaces } from "./test-saved-work.ts";

const access = vi.hoisted(() => ({
  reads: [] as { path: string; start: number }[],
  stats: [] as string[],
  directories: [] as string[],
  databases: [] as string[],
  active: 0,
  most: 0,
  pause: undefined as Promise<void> | undefined,
  pauseFrom: 0,
}));

vi.mock("node:fs", async (load) => {
  const fs = await load<typeof import("node:fs")>();
  const createReadStream = (...args: Parameters<typeof fs.createReadStream>) => {
    const [path, options] = args;
    access.reads.push({
      path: String(path),
      start: typeof options === "object" ? (options.start ?? 0) : 0,
    });
    const stream = fs.createReadStream(...args);
    const hold = access.pause;
    if (hold && access.reads.length >= access.pauseFrom) {
      const read = stream._read.bind(stream);
      stream._read = (size) => void hold.then(() => stream.destroyed || read(size));
    }
    return stream;
  };
  return { ...fs, createReadStream };
});

vi.mock("./native-db.ts", async (load) => {
  const db = await load<typeof import("./native-db.ts")>();
  return {
    readDatabase: (...args: Parameters<typeof db.readDatabase>) => {
      access.databases.push(args[0]);
      return db.readDatabase(...args);
    },
  };
});

vi.mock("node:fs/promises", async (load) => {
  const fs = await load<typeof import("node:fs/promises")>();
  return {
    ...fs,
    lstat: async (path: string) => {
      access.stats.push(path);
      access.most = Math.max(access.most, ++access.active);
      try {
        return await fs.lstat(path);
      } finally {
        access.active--;
      }
    },
    readdir: (path: string, options: { withFileTypes: true }) => {
      access.directories.push(path);
      return fs.readdir(path, options);
    },
  };
});

let home: string, dataDir: string, cache: string, path: string;
let reader: NativeHistory;
let answers: Record<string, boolean | undefined>;
const now = Date.now();
const day = 86_400_000;

function start() {
  reader = new NativeHistory(home, {}, undefined, (agent) => answers[agent], {
    dataDir,
    uid: statSync(home).uid,
  });
}
function restart() {
  reader.close();
  start();
}
/** What a folder search finds once nothing is being read any more, however long that takes. */
async function scannedFolders() {
  for (;;) {
    const { rows, scanning } = await reader.snapshot("folders");
    if (!scanning) return rows;
    await setTimeout(20);
  }
}
function pi(id: string, at = now - 1000, input = 9, responseId?: string) {
  return (
    JSON.stringify({
      timestamp: new Date(at).toISOString(),
      type: "message",
      id,
      message: { role: "assistant", responseId, model: "wave", usage: { input, output: 3 } },
    }) + "\n"
  );
}
function write(text: string) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}
function openCache<T>(read: (db: DatabaseSync) => T) {
  const db = new DatabaseSync(cache, { readOnly: true });
  try {
    return read(db);
  } finally {
    db.close();
  }
}
function stored() {
  return openCache((db) =>
    db
      .prepare("SELECT agent FROM files ORDER BY agent")
      .all()
      .map(({ agent }) => agent),
  );
}
function cacheContains(text: string) {
  return readdirSync(dataDir).some((file) => readFileSync(join(dataDir, file)).includes(text));
}
function clearAccess() {
  access.reads.length = 0;
  access.stats.length = 0;
  access.directories.length = 0;
  access.databases.length = 0;
  access.most = 0;
}
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "usage-cache-"));
  dataDir = join(home, "data");
  mkdirSync(dataDir);
  cache = join(dataDir, usageCacheName);
  path = join(home, savedPlaces.pi);
  answers = { pi: true };
  clearAccess();
  start();
});
afterEach(() => {
  access.pause = undefined;
  access.pauseFrom = 0;
  reader.close();
  vi.restoreAllMocks();
  rmSync(home, { recursive: true, force: true });
});

test("a restart walks unchanged files once with bounded parallel stats and opens no log", async () => {
  write(pi("first"));
  for (let n = 1; n <= 35; n++) writeFileSync(join(dirname(path), n + ".jsonl"), pi(String(n)));
  await reader.refresh();
  const rows = reader.rows;
  expect(rows).toHaveLength(36);
  restart();
  clearAccess();
  expect(await reader.snapshot()).toEqual({ rows, scanning: false });
  expect(access.directories).toEqual([dirname(path)]);
  expect(access.stats).toHaveLength(36);
  expect(new Set(access.stats).size).toBe(36);
  expect(access.most).toBeGreaterThan(1);
  expect(access.most).toBeLessThanOrEqual(8);
  expect(access.reads).toEqual([]);
  await reader.refresh();
  expect(access.stats).toHaveLength(72);
  expect(access.reads).toEqual([]);
});

test("overlapping roots share the walk and the last configured copy still wins", async () => {
  const outer = dirname(path);
  const nested = join(outer, "nested");
  const other = join(nested, "p.jsonl");
  write(pi("shared", now, 1));
  mkdirSync(nested);
  writeFileSync(other, pi("shared", now, 2));
  reader.close();
  const folders = [outer, nested];
  reader = new NativeHistory(
    home,
    {},
    async () => folders,
    (agent) => answers[agent],
    {
      dataDir,
      uid: statSync(home).uid,
    },
  );
  await reader.refresh();
  expect(reader.rows).toMatchObject([{ input: 2 }]);
  expect(access.directories).toEqual([outer, nested]);
  expect(access.stats).toEqual([path, other]);
  expect(access.reads).toHaveLength(2);
  folders.pop();
  clearAccess();
  await reader.refresh();
  expect(reader.rows).toMatchObject([{ input: 1 }]);
  expect(access.directories).toEqual([outer, nested]);
  expect(access.stats).toEqual([other, path]);
  expect(access.reads).toEqual([]);
});

test("overlapping roots keep the first positions of tied requests and the last figures", async () => {
  const nested = join(dirname(path), "nested");
  const other = join(nested, "a.jsonl");
  const folders = [nested];
  const open = () => {
    reader.close();
    reader = new NativeHistory(
      home,
      {},
      async () => folders,
      (agent) => answers[agent],
      {
        dataDir,
        uid: statSync(home).uid,
      },
    );
  };
  write(pi("outer", now, 2));
  mkdirSync(nested);
  writeFileSync(other, pi("inner", now, 1));
  open();
  await reader.refresh();
  expect(reader.rows.map((row) => row.input)).toEqual([1, 2]);
  expect(access.stats).toHaveLength(2);
  expect(access.reads).toHaveLength(2);
  appendFileSync(other, pi("inner-again", now, 3, "shared"));
  appendFileSync(path, pi("outer-again", now, 4, "shared"));
  await reader.refresh();
  expect(reader.rows.map((row) => row.input)).toEqual([1, 3, 2]);
  open();
  clearAccess();
  await reader.refresh();
  expect(reader.rows.map((row) => row.input)).toEqual([1, 3, 2]);
  folders.pop();
  await reader.refresh();
  expect(reader.rows.map((row) => row.input)).toEqual([1, 4, 2]);
  expect(access.reads).toEqual([]);
});

test("successive pieces of one line resume at the same fingerprint across restarts", async () => {
  write(" ".repeat(512 * 1024) + pi("before"));
  const start = statSync(path).size - 256;
  await reader.refresh();
  const next = pi("partial", now, 42);
  for (const part of [next.slice(0, 10), next.slice(10, 60), next.slice(60, -1), "\n"]) {
    restart();
    clearAccess();
    appendFileSync(path, part);
    await reader.refresh();
    expect(access.reads).toEqual([{ path, start }]);
  }
  expect(reader.rows.map((row) => row.input)).toEqual([9, 42]);
});

test("appending reads a bounded fingerprint and the new bytes, falling back on edits and inode changes", async () => {
  const padding = "🐳".repeat(100_000) + "\n";
  const first = pi("first");
  write(padding + first);
  await reader.refresh();
  restart();
  clearAccess();
  appendFileSync(path, pi("second", now));
  await reader.refresh();
  expect(access.reads).toHaveLength(1);
  const previousEnd = Buffer.byteLength(padding + first);
  expect(access.reads[0]!.start).toBeGreaterThanOrEqual(previousEnd - 512);
  expect(access.reads[0]!.start).toBeLessThanOrEqual(previousEnd);
  expect(reader.rows).toHaveLength(2);
  const other = padding + pi("first", now - 1000, 7) + pi("second", now, 8) + pi("third", now + 1);
  clearAccess();
  write(other);
  await reader.refresh();
  expect(access.reads.at(-1)?.start).toBe(0);
  expect(reader.rows.map((row) => row.input)).toEqual([7, 8, 9]);
  clearAccess();
  writeFileSync(path + ".next", pi("elsewhere") + other + pi("fourth", now + 2));
  renameSync(path + ".next", path);
  await reader.refresh();
  expect(access.reads).toEqual([{ path, start: 0 }]);
  expect(reader.rows).toHaveLength(5);
});

test("a newline in the chunk that crosses the unfinished line limit still completes the answer", async () => {
  write(" ".repeat(16 * 1024 * 1024) + pi("complete", now, 42));
  await reader.refresh();
  expect(reader.rows).toMatchObject([{ input: 42 }]);
});

test("resuming partway through a chunk keeps the original unfinished line boundary", async () => {
  write(" ".repeat(250 * 1024) + pi("before"));
  await reader.refresh();
  restart();
  appendFileSync(
    path,
    " ".repeat(16 * 1024 * 1024 + 12 * 1024) + pi("skipped", now, 42) + pi("after", now, 6),
  );
  await reader.refresh();
  expect(reader.rows.map(({ input }) => input)).toEqual([9, 6]);
});

test("a short final chunk can still gain its newline after a restart", async () => {
  write(pi("before") + " ".repeat(16 * 1024 * 1024 + 1));
  await reader.refresh();
  restart();
  appendFileSync(path, pi("inside", now, 42) + pi("after", now, 6));
  await reader.refresh();
  expect(reader.rows.map((row) => row.input)).toEqual([9, 42, 6]);
});

test("a line still too long at a full chunk boundary stays skipped across a restart", async () => {
  write(pi("before") + " ".repeat(17 * 1024 * 1024));
  const oldSize = statSync(path).size;
  await reader.refresh();
  expect(reader.rows).toHaveLength(1);
  restart();
  clearAccess();
  appendFileSync(path, pi("inside", now, 42) + pi("after", now, 6));
  await reader.refresh();
  expect(access.reads[0]!.start).toBeGreaterThanOrEqual(oldSize - 512);
  expect(reader.rows.map((row) => row.input)).toEqual([9, 6]);
});

test("a multi-byte character across stream chunks leaves the next byte position exact", async () => {
  const header = JSON.stringify({ type: "session", id: "reef", cwd: "/🐋" }) + "\r\n";
  const start = 256 * 1024 - 2 - header.indexOf("🐋");
  const whole = " ".repeat(start) + header + pi("first");
  const extra = pi("next", now, 5);
  write(whole + extra.slice(0, 20));
  await reader.refresh();
  expect(reader.rows).toMatchObject([{ cwd: "/🐋" }]);
  restart();
  clearAccess();
  appendFileSync(path, extra.slice(20));
  await reader.refresh();
  expect(reader.rows).toMatchObject([{ cwd: "/🐋" }, { cwd: "/🐋", input: 5 }]);
  expect(access.reads).toEqual([{ path, start: Buffer.byteLength(whole) - 256 }]);
});

test("a last line can replace a request provisionally and become invalid before the next newline", async () => {
  write(pi("same") + pi("same", now, 4).trimEnd());
  await reader.refresh();
  expect(reader.rows).toMatchObject([{ input: 4 }]);
  restart();
  appendFileSync(path, "unfinished\n" + pi("new", now, 5));
  await reader.refresh();
  expect(reader.rows.map((row) => row.input)).toEqual([9, 5]);
  restart();
  expect((await reader.snapshot()).rows.map((row) => row.input)).toEqual([9, 5]);
});

test("an unanswered agent and a folder search alone never reach disk", async () => {
  saveWork(home, now, ["pi", "grok", "codex"]);
  appendFileSync(
    path,
    Array.from({ length: 100 }, (_, n) => pi("old-" + n, now - 92 * day)).join(""),
  );
  answers.codex = false;
  expect((await reader.snapshot("folders")).rows.map((row) => row.agent).sort()).toEqual([
    "grok",
    "pi",
  ]);
  expect(existsSync(cache)).toBe(false);
  await reader.refresh();
  expect(stored()).toEqual(["pi"]);
  expect(cacheContains(savedPlaces.grok)).toBe(false);
  expect(cacheContains(savedPlaces.codex)).toBe(false);
  answers.pi = undefined;
  restart();
  expect(stored()).toEqual([]);
  expect(reader.rows).toEqual([]);
});

test("folder searches expire saved rows without saving answers found only by those searches", async () => {
  const clock = vi.spyOn(Date, "now").mockReturnValue(now);
  write(pi("old-answer", now - 90 * day) + pi("kept-answer", now));
  await reader.refresh();
  restart();
  appendFileSync(path, pi("folders-only", now + 1000));
  expect(await scannedFolders()).toHaveLength(3);
  clock.mockReturnValue(now + 2 * day);
  expect((await reader.snapshot("folders")).rows).toHaveLength(2);
  expect(cacheContains("old-answer")).toBe(false);
  expect(cacheContains("kept-answer")).toBe(true);
  expect(cacheContains("folders-only")).toBe(false);
  restart();
  await reader.refresh();
  expect(reader.rows.map(({ at }) => at)).toEqual([now, now + 1000]);
});

test("a folder search removes the saved path when the entire file ages out", async () => {
  write(pi("old-answer"));
  await reader.refresh();
  expect(stored()).toEqual(["pi"]);
  vi.spyOn(Date, "now").mockReturnValue(now + 92 * day);
  expect((await reader.snapshot("folders")).rows).toEqual([]);
  expect(stored()).toEqual([]);
  expect(cacheContains(path)).toBe(false);
});

test("saved figures return during a scan, and a no removes them immediately and cancels the read", async () => {
  answers.grok = true;
  saveWork(home, now, ["grok"]);
  write(pi("refused-request"));
  await reader.refresh();
  const both = reader.rows;
  expect(both).toHaveLength(2);
  expect(stored()).toEqual(["grok", "pi"]);
  expect(cacheContains("refused-request")).toBe(true);
  restart();
  clearAccess();
  let resume!: () => void;
  access.pause = new Promise((resolve) => {
    resume = resolve;
  });
  appendFileSync(path, pi("another", now, 6));
  try {
    expect(await reader.snapshot()).toEqual({ rows: both, scanning: true });
    await vi.waitFor(() => expect(access.reads).toHaveLength(1));
    const active = reader.refresh();
    expect(await Promise.race([reader.snapshot(), setImmediate()])).toEqual({
      rows: both,
      scanning: true,
    });
    answers.pi = false;
    reader.forget("pi");
    expect(stored()).toEqual(["grok"]);
    expect(cacheContains("refused-request")).toBe(false);
    expect(reader.rows).toMatchObject([{ agent: "grok" }]);
    resume();
    await active;
    expect(stored()).toEqual(["grok"]);
    expect(cacheContains("another")).toBe(false);
    answers.pi = true;
    restart();
    expect(reader.rows).toEqual([]);
    await reader.refresh();
    expect(reader.rows).toHaveLength(3);
  } finally {
    resume();
  }
});

test("cache files are private and contain no message bodies", async () => {
  write(
    JSON.stringify({ type: "session", id: "reef", cwd: "/sea", text: "never-save-this-body" }) +
      "\n" +
      pi("a"),
  );
  await reader.refresh();
  expect(cacheContains("never-save-this-body")).toBe(false);
  expect(cacheContains("reef")).toBe(true);
  for (const file of readdirSync(dataDir))
    expect(statSync(join(dataDir, file)).mode & 0o777).toBe(0o600);
  reader.close();
  chmodSync(cache, 0o644);
  start();
  expect(statSync(cache).mode & 0o777).toBe(0o600);
});

test("a refusal removes the agent's bytes from a multi-page cache and its journal", async () => {
  answers.grok = true;
  saveWork(home, now, ["grok"]);
  const privateId = "withdrawn-request-";
  write(Array.from({ length: 2400 }, (_, i) => pi(privateId + i, now + i)).join(""));
  await reader.refresh();
  expect(cacheContains(privateId)).toBe(true);
  answers.pi = false;
  reader.forget("pi");
  expect(stored()).toEqual(["grok"]);
  expect(cacheContains(privateId)).toBe(false);
  restart();
  clearAccess();
  await reader.refresh();
  expect(reader.rows).toMatchObject([{ agent: "grok", input: 8 }]);
  expect(access.reads).toEqual([]);
});

test("refusal clears saved history even if the cache became read-only while stopped", async () => {
  write(pi("withdrawn-request"));
  await reader.refresh();
  reader.close();
  expect(cacheContains("withdrawn-request")).toBe(true);
  chmodSync(cache, 0o400);
  start();
  answers.pi = false;
  reader.forget("pi");
  expect(cacheContains("withdrawn-request")).toBe(false);
  answers.pi = true;
  await reader.refresh();
  expect(stored()).toEqual(["pi"]);
  expect(statSync(cache).mode & 0o777).toBe(0o600);
});

test("an unsafe cache path is left alone and the report works from the sources", async () => {
  const target = join(home, "target");
  writeFileSync(target, "untouched");
  symlinkSync(target, cache);
  restart();
  write(pi("one"));
  await reader.refresh();
  expect(reader.rows).toHaveLength(1);
  expect(readFileSync(target, "utf8")).toBe("untouched");
});

test.each(["missing", "orphan", "damaged", "version", "block", "unfinished"])(
  "a %s cache is rebuilt from the source without a report error",
  async (fault) => {
    write(pi("one") + pi("two", now));
    await reader.refresh();
    const original = reader.rows;
    reader.close();
    if (fault === "orphan") {
      rmSync(cache);
      writeFileSync(cache + "-wal", "orphan");
      writeFileSync(cache + "-shm", "orphan");
    } else if (fault === "missing") rmSync(cache);
    else if (fault === "damaged") writeFileSync(cache, "bad cache");
    else {
      const db = new DatabaseSync(cache);
      try {
        if (fault === "version") db.exec("PRAGMA user_version=1000");
        if (fault === "block") db.exec("UPDATE blocks SET data = '[]'");
        if (fault === "unfinished") db.exec("UPDATE files SET data = NULL");
      } finally {
        db.close();
      }
    }
    clearAccess();
    start();
    await reader.refresh();
    expect(access.reads).toEqual([{ path, start: 0 }]);
    expect(reader.rows).toEqual(original);
    restart();
    clearAccess();
    expect(await reader.snapshot()).toEqual({ rows: original, scanning: false });
    expect(access.reads).toEqual([]);
  },
);

test("old rows leave an unchanged file and its cache without losing the session for later answers", async () => {
  const clock = vi.spyOn(Date, "now").mockReturnValue(now);
  write(
    JSON.stringify({ type: "session", id: "known", cwd: "/room" }) +
      "\n" +
      pi("expired-on-arrival", now - 92 * day) +
      pi("expiring-soon", now - 90 * day) +
      pi("kept", now),
  );
  await reader.refresh();
  expect(reader.rows).toHaveLength(2);
  expect(cacheContains("expired-on-arrival")).toBe(false);
  clock.mockReturnValue(now + 2 * day);
  clearAccess();
  await reader.refresh();
  expect(reader.rows).toMatchObject([{ at: now }]);
  expect(access.reads).toEqual([]);
  expect(
    openCache((db) => db.prepare("SELECT data FROM blocks").all()).some(({ data }) =>
      String(data).includes("expiring-soon"),
    ),
  ).toBe(false);
  restart();
  await reader.refresh();
  expect(access.reads).toEqual([]);
  expect(reader.rows).toHaveLength(1);
  appendFileSync(path, pi("later", now + day));
  await reader.refresh();
  expect(reader.rows).toMatchObject([{ session: "known" }, { session: "known" }]);
});

test("an appended correction changes just its block and the final block", async () => {
  write(Array.from({ length: 1300 }, (_, n) => pi("n" + n, now + n)).join(""));
  await reader.refresh();
  const before = openCache((db) =>
    db.prepare("SELECT part,checksum FROM blocks ORDER BY part").all(),
  );
  expect(before).toHaveLength(3);
  const watch = new DatabaseSync(cache);
  try {
    watch.exec(`CREATE TABLE writes (part INTEGER);
      CREATE TRIGGER watch AFTER INSERT ON blocks BEGIN INSERT INTO writes VALUES (new.part); END`);
    appendFileSync(path, pi("n40", now + 40, 44) + pi("extra", now + 1500, 21));
    await reader.refresh();
    expect(watch.prepare("SELECT part FROM writes ORDER BY part").all()).toEqual([
      { part: 0 },
      { part: 2 },
    ]);
    expect(reader.rows).toHaveLength(1301);
    expect(reader.rows[40]?.input).toBe(44);
    expect(reader.rows.at(-1)?.input).toBe(21);
    expect(watch.prepare("SELECT part,checksum FROM blocks ORDER BY part").all()[1]).toEqual(
      before[1],
    );
  } finally {
    watch.close();
  }
  const expected = reader.rows;
  restart();
  clearAccess();
  expect((await reader.snapshot()).rows).toEqual(expected);
  expect(access.reads).toEqual([]);
});

test("the last matching file wins a duplicate request, even after moving or removing a file", async () => {
  const answer = (input: number) => pi("same", now, input, "shared");
  write(answer(1));
  const other = join(dirname(path), "z.jsonl");
  writeFileSync(other, answer(2));
  await reader.refresh();
  expect(reader.rows).toMatchObject([{ input: 2, session: "z" }]);
  appendFileSync(path, answer(3));
  await reader.refresh();
  expect(reader.rows).toMatchObject([{ input: 2, session: "z" }]);
  const moved = join(dirname(path), "a.jsonl");
  renameSync(other, moved);
  restart();
  await reader.refresh();
  expect(reader.rows).toMatchObject([{ input: 3, session: "p" }]);
  rmSync(path);
  await reader.refresh();
  expect(reader.rows).toMatchObject([{ input: 2, session: "a" }]);
});

test("a new request can collide with another file after more requests extended its original range", async () => {
  write(pi("a", now, 1) + pi("c", now + 1, 2));
  const other = join(dirname(path), "z.jsonl");
  writeFileSync(other, pi("a", now + 2, 3));
  await reader.refresh();
  restart();
  await reader.refresh();
  appendFileSync(path, pi("b", now + 3, 4) + pi("beyond", now + 4, 5) + pi("z", now + 5, 6));
  await reader.refresh();
  expect(reader.rows).toHaveLength(6);
  appendFileSync(other, pi("same", now + 6, 7, "p:z"));
  await reader.refresh();
  expect(reader.rows.map(({ input }) => input)).toEqual([1, 2, 3, 4, 5, 7]);
  restart();
  await reader.refresh();
  expect(reader.rows.map(({ input }) => input)).toEqual([1, 2, 3, 4, 5, 7]);
});

test.each(["stop", "refusal"])(
  "a %s between batches cannot publish a partial file",
  async (action) => {
    answers.grok = true;
    saveWork(home, now, ["grok"]);
    write(Array.from({ length: 1100 }, (_, n) => pi("request-" + n, now + n)).join(""));
    await reader.refresh();
    const expected = reader.rows;
    reader.close();
    const store = new NativeCache(
      { dataDir, uid: statSync(home).uid },
      (agent) => answers[agent] === true,
    );
    const controller = new AbortController();
    try {
      const files = await store.load("pi", controller.signal);
      const file = files.get(path)!;
      expect(file.blocks.length).toBeGreaterThan(1);
      let time = 0;
      const clock = vi.spyOn(performance, "now").mockImplementation(() => {
        time += 10;
        return time;
      });
      const writing = store.save("pi", new Map([[path, { file }]]), controller.signal);
      clock.mockRestore();
      expect(
        openCache((db) =>
          db
            .prepare(
              "SELECT count(*) AS n FROM blocks JOIN files ON file = files.id WHERE agent='pi'",
            )
            .get(),
        ),
      ).toEqual({ n: 1 });
      controller.abort();
      if (action === "refusal") {
        answers.pi = false;
        store.forget("pi");
        expect(stored()).toEqual(["grok"]);
      } else store.close();
      await writing;
    } finally {
      store.close();
    }
    start();
    clearAccess();
    await reader.refresh();
    expect(openCache((db) => db.prepare("PRAGMA integrity_check").get())).toEqual({
      integrity_check: "ok",
    });
    if (action === "refusal") {
      expect(reader.rows).toEqual(expected.filter((row) => row.agent === "grok"));
      expect(access.reads).toEqual([]);
      expect(cacheContains("request-0")).toBe(false);
    } else {
      expect(access.reads).toEqual([{ path, start: 0 }]);
      expect(reader.rows).toEqual(expected);
    }
  },
);

test("correcting a fast clock brings eligible rows back, even after a restart", async () => {
  const clock = vi.spyOn(Date, "now").mockReturnValue(now + 2 * day);
  write(pi("earlier", now - 90 * day) + pi("later", now));
  await reader.refresh();
  expect(reader.rows).toMatchObject([{ at: now }]);
  clock.mockReturnValue(now);
  restart();
  clearAccess();
  await reader.refresh();
  expect(reader.rows).toMatchObject([{ at: now - 90 * day }, { at: now }]);
  expect(access.reads).toEqual([{ path, start: 0 }]);
});

test("a corrected answer keeps its original position when its timestamp ties on a full read", async () => {
  write(pi("a", now - 1000, 1) + pi("b", now, 2) + pi("a", now, 3));
  await reader.refresh();
  expect(reader.rows.map(({ input }) => input)).toEqual([3, 2]);
});

test("a later file can supply the tied timestamp for a corrected request in the first file", async () => {
  const clock = vi.spyOn(Date, "now").mockReturnValue(now);
  write(pi("a", now - 90 * day, 1, "shared") + pi("b", now, 2));
  writeFileSync(join(dirname(path), "z.jsonl"), pi("a", now, 3, "shared"));
  await reader.refresh();
  clock.mockReturnValue(now + 2 * day);
  await reader.refresh();
  expect(reader.rows.map(({ input }) => input)).toEqual([2, 3]);
  restart();
  appendFileSync(path, pi("a", now + 1000, 4, "shared"));
  await reader.refresh();
  expect(reader.rows.map(({ input }) => input)).toEqual([3, 2]);
  restart();
  await reader.refresh();
  expect(reader.rows.map(({ input }) => input)).toEqual([3, 2]);
});

test("reading old history does not accumulate expired request IDs in the parser", async () => {
  const log = new UsageLog("pi", "session", now - 91 * day);
  log.add("kept", now, "wave", 1, 0);
  for (let i = 0; i < 250_000; i++) log.add("p:entry-" + i, now - 92 * day, "wave", 2, 0);
  expect(log.rows.size).toBe(1);
  expect(log.rows.get("kept")?.input).toBe(1);
  const next = new UsageLog("pi", "session", now - 91 * day);
  for (let i = 0; i < 8; i++) next.add("p:entry-fresh-a-" + i, now, "wave", 1, 0);
  expect(await log.expired.overlaps(next.rows, new AbortController().signal)).toBe(false);
});

test("folder searches resume after two million expired requests without saving them", async () => {
  answers.pi = undefined;
  const clock = vi.spyOn(Date, "now").mockReturnValue(now);
  vi.spyOn(UsageLog.prototype, "parse").mockImplementationOnce(function (this: UsageLog) {
    for (let i = 0; i < 2_000_000; i++) this.expired.add("p:archived-" + i);
  });
  write(
    pi("archived-prefix", now - 92 * day) +
      '{"type":"session","id":"p","cwd":"/reef"}\n' +
      pi("first", now - 92 * day, 1) +
      pi("second", now - 92 * day, 2),
  );
  await reader.snapshot("folders");
  await scannedFolders();
  for (let i = 0; i < 4; i++) {
    clearAccess();
    const before = statSync(path).size;
    appendFileSync(path, pi("fresh-" + i, now + i));
    clock.mockReturnValue(now + (i + 1) * 4000);
    const rows = await scannedFolders();
    expect(rows).toHaveLength(i + 1);
    expect(rows.at(-1)?.cwd).toBe("/reef");
    expect(access.reads).toEqual([{ path, start: before - 256 }]);
    expect(existsSync(cache)).toBe(false);
  }
  clearAccess();
  const before = statSync(path).size;
  appendFileSync(path, pi("first", now, 3));
  clock.mockReturnValue(now + 20_000);
  await scannedFolders();
  expect(access.reads).toEqual([{ path, start: before - 256 }]);
  expect(existsSync(cache)).toBe(false);
  answers.pi = true;
  await reader.refresh();
  expect(reader.rows.map(({ input }) => input)).toEqual([3, 9, 9, 9, 9]);
  restart();
  appendFileSync(path, pi("second", now, 4));
  await reader.refresh();
  expect(reader.rows.map(({ input }) => input)).toEqual([3, 4, 9, 9, 9, 9]);
});

test("a compressed log with one current request needs no second pass when the filter fills", async () => {
  path += ".zst";
  mkdirSync(dirname(path), { recursive: true });
  const text = pi("padding", now - 92 * day).repeat(110_000) + pi("current");
  writeFileSync(path, zstdCompressSync(Buffer.from(text)));
  await reader.refresh();
  expect(reader.rows).toHaveLength(1);
  expect(access.reads).toEqual([{ path, start: 0 }]);
});

test("a folder search still orders an old correction tied by another file after the filter fills", async () => {
  const clock = vi.spyOn(Date, "now").mockReturnValue(now);
  write(
    pi("padding", now - 92 * day).repeat(110_000) +
      pi("a", now - 92 * day, 1, "shared") +
      '{"type":"session","id":"p","cwd":"/reef"}\n' +
      pi("b", now, 2),
  );
  writeFileSync(
    join(dirname(path), "z.jsonl"),
    '{"type":"session","id":"z","cwd":"/shoal"}\n' + pi("a", now, 3, "shared"),
  );
  const folders = async () => (await scannedFolders()).map((row) => row.cwd);
  expect(await folders()).toEqual(["/reef", "/shoal"]);
  appendFileSync(path, pi("a", now + 1, 4, "shared"));
  clock.mockReturnValue(now + 4000);
  expect(await folders()).toEqual(["/shoal", "/reef"]);
  expect(existsSync(cache)).toBe(false);
  clearAccess();
  const before = statSync(path).size;
  appendFileSync(
    path,
    pi("a", now + 1, 7, "shared") +
      pi("next", now + 2, 5) +
      '{"type":"session","id":"p","cwd":"/shoal"}\n' +
      pi("last", now + 2, 6),
  );
  clock.mockReturnValue(now + 8000);
  expect(await folders()).toEqual(["/shoal", "/reef", "/reef", "/shoal"]);
  expect(access.reads).toEqual([{ path, start: before - 256 }]);
  await reader.refresh();
  restart();
  clearAccess();
  await reader.refresh();
  expect(reader.rows.map((row) => row.input)).toEqual([3, 2, 5, 6]);
  expect(access.reads).toEqual([]);
});

test.each(["usage", "folders"] as const)(
  "a long expired prefix first read by %s stays out of the saved position and still orders corrections",
  async (first) => {
    write(
      pi("old-first", now - 92 * day, 1) +
        Array.from({ length: 10_000 }, (_, i) => pi("retired-" + i, now - 92 * day)).join("") +
        pi("current", now, 2),
    );
    if (first === "folders") {
      await scannedFolders();
      expect(existsSync(cache)).toBe(false);
    }
    await reader.refresh();
    expect(
      openCache((db) => db.prepare("SELECT length(data) AS bytes FROM files").get()?.bytes),
    ).toBeLessThan(100_000);
    expect(cacheContains("retired-")).toBe(false);
    restart();
    clearAccess();
    appendFileSync(path, pi("next", now, 3));
    await reader.refresh();
    expect(access.reads).toHaveLength(1);
    expect(access.reads[0]!.start).toBeGreaterThan(0);
    appendFileSync(path, pi("old-first", now, 4));
    await reader.refresh();
    expect(reader.rows.map(({ input }) => input)).toEqual([4, 2, 3]);
    restart();
    clearAccess();
    appendFileSync(path, pi("old-first", now, 5));
    await reader.refresh();
    expect(reader.rows.map(({ input }) => input)).toEqual([5, 2, 3]);
    expect(access.reads).toHaveLength(1);
    expect(access.reads[0]!.start).toBeGreaterThan(0);
  },
);

test("damaged expiry data triggers a fresh read and refusal clears its replacement", async () => {
  write(
    Array.from({ length: 100 }, (_, i) => pi("retired-" + i, now - 92 * day)).join("") +
      pi("current", now, 2),
  );
  await reader.refresh();
  const db = new DatabaseSync(cache);
  try {
    expect(
      db.prepare("UPDATE filters SET bits = zeroblob(length(bits))").run().changes,
    ).toBeGreaterThan(0);
    restart();
    appendFileSync(path, pi("retired-0", now, 3));
    await reader.refresh();
    expect(reader.rows.map(({ input }) => input)).toEqual([3, 2]);
    expect(db.prepare("SELECT count(*) AS n FROM filters").get()?.n).toBeGreaterThan(0);
    answers.pi = false;
    reader.forget("pi");
    expect(db.prepare("SELECT count(*) AS n FROM filters").get()?.n).toBe(0);
  } finally {
    db.close();
  }
});

test("an expired first appearance still orders a current correction on a cold read", async () => {
  write(pi("a", now - 92 * day, 1) + pi("b", now, 2) + pi("a", now, 3));
  await reader.refresh();
  expect(reader.rows.map(({ input }) => input)).toEqual([3, 2]);
  appendFileSync(path, pi("a", now - 92 * day, 4));
  await reader.refresh();
  expect(reader.rows.map(({ input }) => input)).toEqual([2]);
});

test("a multi-model shutdown resumes after many earlier shutdowns have expired", async () => {
  answers = { copilot: true };
  path = join(home, savedPlaces.copilot);
  const shutdown = (at: number) =>
    JSON.stringify({
      timestamp: new Date(at).toISOString(),
      type: "session.shutdown",
      data: {
        modelMetrics: { wave: { usage: { inputTokens: 1 } }, foam: { usage: { inputTokens: 2 } } },
      },
    }) + "\n";
  write(Array.from({ length: 512 }, (_, i) => shutdown(now - 92 * day + i)).join(""));
  await reader.refresh();
  for (let i = 0; i < 3; i++) {
    restart();
    clearAccess();
    const before = statSync(path).size;
    appendFileSync(path, shutdown(now + i));
    await reader.refresh();
    expect(reader.rows).toHaveLength(2 * (i + 1));
    expect(access.reads).toEqual([{ path, start: before - 256 }]);
  }
});

test("a correction keeps its position when the earlier copy crosses the cutoff during the append", async () => {
  const clock = vi.spyOn(Date, "now").mockReturnValue(now);
  write(pi("a", now - 90 * day, 1) + pi("b", now, 2));
  await reader.refresh();
  clock.mockReturnValue(now + 2 * day);
  appendFileSync(path, pi("a", now, 3));
  await reader.refresh();
  expect(reader.rows.map(({ input }) => input)).toEqual([3, 2]);
});

test("a late correction to an expired ID ties in its original position, even before its newline", async () => {
  const clock = vi.spyOn(Date, "now").mockReturnValue(now);
  write(pi("a", now - 90 * day, 1) + pi("b", now, 2));
  await reader.refresh();
  clock.mockReturnValue(now + 2 * day);
  await reader.refresh();
  expect(reader.rows.map(({ input }) => input)).toEqual([2]);
  restart();
  appendFileSync(path, pi("a", now, 3).trimEnd());
  await reader.refresh();
  expect(reader.rows.map(({ input }) => input)).toEqual([3, 2]);
  restart();
  appendFileSync(path, "\n");
  await reader.refresh();
  expect(reader.rows.map(({ input }) => input)).toEqual([3, 2]);
});

test("new answers with tied timestamps still resume after another answer expires", async () => {
  const clock = vi.spyOn(Date, "now").mockReturnValue(now);
  const old = Array.from({ length: 1024 }, (_, i) => pi("old-" + i, now - 90 * day, 1));
  write(old.join("") + pi("b", now, 2));
  await reader.refresh();
  clock.mockReturnValue(now + 2 * day);
  await reader.refresh();
  restart();
  clearAccess();
  appendFileSync(path, pi("c", now, 3) + pi("d", now, 4));
  await reader.refresh();
  expect(reader.rows.map(({ input }) => input)).toEqual([2, 3, 4]);
  expect(access.reads).toHaveLength(1);
  expect(access.reads[0]!.start).toBeGreaterThan(0);
});

test("answers tied at a new time keep their original positions when a previous copy ages out", async () => {
  const clock = vi.spyOn(Date, "now").mockReturnValue(now);
  write(pi("moved", now - 90 * day, 1) + pi("first", now, 2) + pi("next", now, 3));
  await reader.refresh();
  restart();
  appendFileSync(path, pi("moved", now, 4).trimEnd());
  await reader.refresh();
  expect(reader.rows.map(({ input }) => input)).toEqual([4, 2, 3]);
  clock.mockReturnValue(now + 2 * day);
  restart();
  await reader.refresh();
  expect(reader.rows.map(({ input }) => input)).toEqual([4, 2, 3]);
  appendFileSync(path, "\n" + pi("first", now, 5));
  await reader.refresh();
  expect(reader.rows.map(({ input }) => input)).toEqual([4, 5, 3]);
  restart();
  await reader.refresh();
  expect(reader.rows.map(({ input }) => input)).toEqual([4, 5, 3]);
  appendFileSync(path, pi("next", now + 1, 6) + pi("next", now, 7));
  await reader.refresh();
  expect(reader.rows.map(({ input }) => input)).toEqual([4, 5, 7]);
  const fresh = new NativeHistory(home, {}, undefined, (agent) => answers[agent]);
  try {
    await fresh.refresh();
    expect(reader.rows).toEqual(fresh.rows);
  } finally {
    fresh.close();
  }
});

test("a repeated total on the first new line does not replace a saved answer", async () => {
  answers = { codex: true };
  saveWork(home, now, ["codex"]);
  await reader.refresh();
  const event = (total: number) =>
    JSON.stringify({
      timestamp: new Date(now + 1).toISOString(),
      type: "event_msg",
      payload: {
        type: "token_count",
        info: {
          total_token_usage: { total_tokens: total },
          last_token_usage: { input_tokens: 100 },
        },
      },
    }) + "\n";
  restart();
  appendFileSync(join(home, savedPlaces.codex), event(12) + event(112));
  await reader.refresh();
  expect(reader.rows).toMatchObject([
    { session: "thread", cwd: "/other", model: "model", at: now, input: 4 },
    { session: "thread", cwd: "/other", model: "model", at: now + 1, input: 100 },
  ]);
});

test("a partial last line that ages out leaves no stale request in the saved figures", async () => {
  write(pi("same", now, 3) + pi("same", now - 100 * day, 2).trimEnd());
  await reader.refresh();
  expect(reader.rows).toEqual([]);
  restart();
  appendFileSync(path, "invalid\n" + pi("old", now - 100 * day).trimEnd());
  await reader.refresh();
  expect(reader.rows).toMatchObject([{ input: 3 }]);
  expect(
    openCache((db) => db.prepare("SELECT data FROM files").all()).some(({ data }) =>
      String(data).includes("p:old"),
    ),
  ).toBe(false);
});

test("stopping a long scan keeps completed batches and only the rest are opened next time", async () => {
  write(pi("first"));
  for (let i = 1; i < 65; i++) writeFileSync(join(dirname(path), i + ".jsonl"), pi(String(i)));
  let resume!: () => void;
  access.pause = new Promise((resolve) => {
    resume = resolve;
  });
  access.pauseFrom = 65;
  const scan = reader.refresh();
  try {
    await vi.waitFor(() => expect(access.reads).toHaveLength(65));
    expect(stored()).toHaveLength(64);
  } finally {
    reader.close();
    resume();
    await scan;
  }
  const last = access.reads.at(-1);
  clearAccess();
  start();
  await reader.refresh();
  expect(reader.rows).toHaveLength(65);
  expect(access.reads).toEqual([last]);
});

test("an unchanged compressed log and databases are reused, then read whole on change", async () => {
  answers = { pi: true, opencode: true, antigravity: true };
  saveWork(home, now, ["opencode", "antigravity"]);
  const compressed = path + ".zst";
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(compressed, zstdCompressSync(pi("one")));
  await reader.refresh();
  expect(reader.rows).toHaveLength(3);
  restart();
  clearAccess();
  expect((await reader.snapshot()).scanning).toBe(false);
  expect(access.reads).toEqual([]);
  expect(access.databases).toEqual([]);
  writeFileSync(compressed, zstdCompressSync(pi("two", now, 17) + pi("three", now + 1, 18)));
  const dbPath = join(home, savedPlaces.opencode);
  const database = new DatabaseSync(dbPath);
  database.exec("DELETE FROM session_message");
  database.close();
  await reader.refresh();
  expect(access.reads).toEqual([{ path: compressed, start: 0 }]);
  expect(access.databases).toEqual([dbPath]);
  expect(reader.rows.map(({ input }) => input)).toEqual([7, 17, 18]);
});

test("assistant speed survives cache reload, duplicate suppression and append", async () => {
  answers = { claudecode: true, pi: false };
  path = join(home, savedPlaces.claudecode);
  const line = (id: string, speed: string) =>
    JSON.stringify({
      type: "assistant",
      timestamp: new Date(now).toISOString(),
      sessionId: "s",
      message: { id, model: "m", usage: { speed, input_tokens: 5 } },
    }) + "\n";
  write(line("one", "standard") + line("one", "fast"));
  await reader.refresh();
  restart();
  clearAccess();
  expect((await reader.snapshot()).rows).toMatchObject([{ fast: true }]);
  expect(access.reads).toEqual([]);
  appendFileSync(path, line("two", "standard"));
  await reader.refresh();
  expect(reader.rows).toMatchObject([{ fast: true }, { fast: false }]);
  restart();
  expect((await reader.snapshot()).rows).toMatchObject([{ fast: true }, { fast: false }]);
});
