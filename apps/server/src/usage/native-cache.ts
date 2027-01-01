import { windowsFiles, owned } from "../private-files.ts";
import { lstatSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync, type SQLOutputValue } from "node:sqlite";
import { setImmediate } from "node:timers/promises";
import { crc32 } from "node:zlib";
import { bestEffort } from "../best-effort.ts";
import { checkDatabaseFiles, createDatabaseFile, databaseFiles } from "../database.ts";
import { inTransaction } from "../session-store.ts";
import { ExpiredRequests, type ExpiryPages } from "./native-expired.ts";
import type { NativeUsage } from "./native-log.ts";
import type { FilePosition } from "./native-reader.ts";
import { AgentRows, RowBlock, type CacheChange, type SavedFile } from "./native-rows.ts";

export interface CacheLocation {
  dataDir: string;
  uid: number | undefined;
}

export const usageCacheName = "usage-cache.db";
const layout = 3;

type Header = Pick<FilePosition, "stamp"> & {
  cursor?: Omit<NonNullable<FilePosition["cursor"]>, "expired"> & {
    expired?: ReturnType<ExpiredRequests["save"]>;
  };
  since: number;
  oldest: number | null;
  speeds: boolean;
  tail?: [string, NativeUsage | null][];
  parts: number;
  count: number;
};

interface Group {
  session: string;
  cwd: string;
  model: string | null;
  fast?: boolean;
  first: number;
  keys: string[];
  figures: number[];
}

function pack({ keys, rows }: RowBlock) {
  const groups: Group[] = [];
  for (let i = 0; i < keys.length; i++) {
    const { session, cwd, at, model, fast, input, output, read, write, cost } = rows[i]!;
    let group = groups.at(-1);
    if (
      !group ||
      group.session !== session ||
      group.cwd !== cwd ||
      group.model !== model ||
      group.fast !== fast
    ) {
      group = { session, cwd, model, fast, first: at, keys: [], figures: [] };
      groups.push(group);
    }
    group.keys.push(keys[i]!);
    group.figures.push(at - group.first, input, output, read, write, cost ?? -1);
  }
  return JSON.stringify(groups);
}

function unpack(agent: string, data: string) {
  const block = new RowBlock();
  for (const { session, cwd, model, fast, first, keys, figures } of JSON.parse(data) as Group[]) {
    let index = 0;
    for (const key of keys) {
      const at = first + figures[index++]!,
        input = figures[index++]!,
        output = figures[index++]!;
      const read = figures[index++]!,
        write = figures[index++]!,
        cost = figures[index++];
      block.push(key, {
        agent,
        session,
        cwd,
        at,
        model,
        input,
        output,
        read,
        write,
        ...(fast !== undefined && { fast }),
        cost: cost === -1 ? null : cost,
      });
    }
  }
  return block;
}

function checked(row: Record<string, SQLOutputValue> | undefined) {
  if (!row || typeof row.data !== "string" || crc32(row.data) !== row.checksum)
    throw new Error("Incomplete usage cache");
  return row.data;
}

function removeCacheFile(path: string, uid: number | undefined) {
  const info = lstatSync(path, { throwIfNoEntry: false });
  if (info?.isFile() && !windowsFiles() && owned(info, uid)) rmSync(path);
}

function present(path: string, uid: number | undefined) {
  const files = databaseFiles(path);
  if (!lstatSync(path, { throwIfNoEntry: false })) {
    for (const sidecar of [files.wal, files.shm]) removeCacheFile(sidecar, uid);
  }
  return checkDatabaseFiles(files, uid, () => "").db;
}

function connect(path: string) {
  const db = new DatabaseSync(path, { allowExtension: false });
  try {
    db.exec(`PRAGMA trusted_schema = OFF;
      PRAGMA secure_delete = ON;
      PRAGMA foreign_keys = ON;
      PRAGMA synchronous = OFF;
      PRAGMA auto_vacuum = FULL;
      PRAGMA cache_size = -16384;
      PRAGMA journal_mode = WAL;
      PRAGMA wal_autocheckpoint = 256`);
    const version = db.prepare("PRAGMA user_version").get()?.user_version;
    if (version === 0) {
      db.exec(`BEGIN;
        CREATE TABLE files (
          id INTEGER PRIMARY KEY, agent TEXT NOT NULL, path TEXT NOT NULL,
          data TEXT, checksum INTEGER, UNIQUE (agent, path)
        ) STRICT;
        CREATE TABLE blocks (
          file INTEGER NOT NULL REFERENCES files (id) ON DELETE CASCADE,
          part INTEGER NOT NULL, data TEXT NOT NULL, checksum INTEGER NOT NULL,
          PRIMARY KEY (file, part)
        ) STRICT, WITHOUT ROWID;
        CREATE TABLE filters (
          file INTEGER NOT NULL REFERENCES files (id) ON DELETE CASCADE,
          part INTEGER NOT NULL, bits BLOB NOT NULL, checksum INTEGER NOT NULL,
          PRIMARY KEY (file, part)
        ) STRICT, WITHOUT ROWID;
        PRAGMA user_version = ${layout};
        COMMIT`);
    } else if (version !== layout) throw new Error("Unknown usage cache format");
    const interrupted = db.prepare("DELETE FROM files WHERE data IS NULL").run();
    if (interrupted.changes) db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

export class NativeCache {
  #path: string;
  #uid: number | undefined;
  #db?: DatabaseSync;
  #allowed: (agent: string) => boolean;

  constructor({ dataDir, uid }: CacheLocation, allowed: (agent: string) => boolean) {
    this.#path = join(dataDir, usageCacheName);
    this.#uid = uid;
    this.#allowed = allowed;
    const db = this.#open(false);
    if (!db) return;
    try {
      for (const { agent } of db.prepare("SELECT DISTINCT agent FROM files").all()) {
        if (typeof agent === "string" && !allowed(agent)) this.forget(agent);
      }
    } catch {
      this.#discard();
    }
  }

  #open(create: boolean) {
    if (windowsFiles()) return;
    if (this.#db) return this.#db;
    try {
      if (!present(this.#path, this.#uid)) {
        if (!create) return;
        createDatabaseFile(this.#path);
      }
      try {
        this.#db = connect(this.#path);
      } catch {
        this.#discard();
        createDatabaseFile(this.#path);
        this.#db = connect(this.#path);
      }
    } catch {
      this.#discard();
      return;
    }
    return this.#db;
  }

  close() {
    const db = this.#db;
    this.#db = undefined;
    if (db) bestEffort(() => db.close());
  }

  #discard() {
    this.close();
    const files = databaseFiles(this.#path);
    for (const path of [files.wal, files.shm, files.db])
      bestEffort(() => removeCacheFile(path, this.#uid));
  }

  forget(agent: string) {
    const db = this.#open(false);
    if (!db) return;
    try {
      db.prepare("DELETE FROM files WHERE agent = ?").run(agent);
      db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    } catch {
      this.#discard();
    }
  }

  canSave(agent: string) {
    return this.#allowed(agent) && !!this.#open(true);
  }

  expiryPages(agent: string, path: string, writable: () => boolean): ExpiryPages {
    return {
      append: (part, bits) => {
        if (!writable() || !this.#allowed(agent)) return false;
        const db = this.#open(true);
        if (!db) return false;
        try {
          return inTransaction(db, () => {
            if (!part)
              db.prepare(`INSERT INTO files (agent, path) VALUES (?, ?)
                ON CONFLICT (agent, path) DO UPDATE SET data = NULL`).run(agent, path);
            return !!db
              .prepare(`INSERT OR REPLACE INTO filters
              SELECT id, ?, ?, ? FROM files WHERE agent = ? AND path = ?`)
              .run(part, bits, crc32(bits), agent, path).changes;
          });
        } catch {
          this.#discard();
          return false;
        }
      },
      some: (count, test) => {
        const db = this.#db;
        if (!db) return true;
        try {
          const parts =
            db.prepare(`SELECT bits, filters.checksum FROM filters JOIN files ON file = files.id
            WHERE agent = ? AND path = ? AND part < ?`);
          let found = 0;
          for (const { bits, checksum } of parts.iterate(agent, path, count)) {
            if (!(bits instanceof Uint8Array) || crc32(bits) !== checksum || test(bits))
              return true;
            found++;
          }
          return found !== count;
        } catch {
          this.#discard();
          return true;
        }
      },
    };
  }

  async load(
    agent: string,
    signal: AbortSignal,
    include?: (path: string, oldest: number) => boolean,
    writable = () => !signal.aborted,
  ) {
    const files = new Map<string, SavedFile>();
    const db = this.#db;
    if (!db || signal.aborted || !this.#allowed(agent)) return files;
    try {
      const get = db.prepare("SELECT data, checksum FROM blocks WHERE file = ? AND part = ?");
      const headers = db
        .prepare("SELECT id, path, data, checksum FROM files WHERE agent = ?")
        .all(agent);
      let start = performance.now();
      for (const item of headers) {
        const { stamp, cursor, tail, parts, count, since, oldest, speeds } = JSON.parse(
          checked(item),
        ) as Header;
        if (!speeds) continue;
        if (include && !include(String(item.path), oldest ?? Infinity)) continue;
        if (
          !stamp ||
          !Number.isSafeInteger(since) ||
          !Number.isSafeInteger(parts) ||
          parts < 0 ||
          (cursor &&
            (!Number.isSafeInteger(cursor.offset) ||
              cursor.offset < 0 ||
              cursor.offset > stamp.size ||
              !cursor.state))
        )
          throw new Error("Invalid usage position");
        const blocks: RowBlock[] = [];
        let total = 0;
        for (let part = 0; part < parts; part++) {
          const block = unpack(agent, checked(get.get(item.id!, part)));
          total += block.rows.length;
          blocks.push(block);
          if (performance.now() - start >= 4) {
            await setImmediate();
            if (signal.aborted || this.#db !== db) return new Map<string, SavedFile>();
            start = performance.now();
          }
        }
        if (count !== total) throw new Error("Missing usage rows");
        files.set(String(item.path), {
          stamp,
          cursor: cursor && {
            ...cursor,
            expired: new ExpiredRequests(
              this.expiryPages(agent, String(item.path), writable),
              cursor.expired,
            ),
          },
          blocks,
          since,
          tail: tail && new Map(tail),
        });
      }
    } catch {
      files.clear();
      this.#discard();
    }
    return files;
  }

  async expire(
    agent: string,
    changes: Map<string, CacheChange | undefined>,
    since: number,
    signal: AbortSignal,
  ) {
    if (!changes.size || !this.#db) return;
    const expired = new AgentRows();
    const saved = await this.load(agent, signal, (path, oldest) => {
      if (!changes.has(path)) return false;
      if (changes.get(path)) return oldest < since;
      expired.drop(path);
      return false;
    });
    for (const [path, file] of saved) {
      expired.trim(path, file, since);
      const pending = changes.get(path);
      if (pending) pending.parts = undefined;
    }
    await this.save(agent, expired.changes, signal, true);
  }

  *#write(db: DatabaseSync, agent: string, changes: Map<string, CacheChange | undefined>) {
    const remove = db.prepare("DELETE FROM files WHERE id = ?");
    const removeFilters = db.prepare("DELETE FROM filters WHERE file = ? AND part >= ?");
    const trim = db.prepare(`DELETE FROM blocks WHERE file = ? AND part IN (
      SELECT part FROM blocks WHERE file = ? LIMIT 8
    )`);
    const find = db.prepare("SELECT id FROM files WHERE agent = ? AND path = ?");
    const create = db.prepare("INSERT INTO files (agent, path) VALUES (?, ?)");
    const put = db.prepare("INSERT OR REPLACE INTO blocks VALUES (?, ?, ?, ?)");
    const filter = db.prepare("INSERT OR REPLACE INTO filters VALUES (?, ?, ?, ?)");
    const update = db.prepare("UPDATE files SET data = ?, checksum = ? WHERE id = ?");
    for (const [path, change] of changes) {
      const old = find.get(agent, path);
      if (old) {
        update.run(null, null, old.id!);
        if (!change?.parts) {
          while (trim.run(old.id!, old.id!).changes === 8) yield;
          if (!change) remove.run(old.id!);
          else removeFilters.run(old.id!, change.file.cursor?.expired.pages ?? 0);
        }
      }
      if (change) {
        const { file, parts } = change;
        const id = old ? old.id! : create.run(agent, path).lastInsertRowid;
        for (const { part, bits } of file.cursor?.expired.pending() ?? []) {
          filter.run(id, part, bits, crc32(bits));
          yield;
        }
        for (const part of old && parts ? parts : file.blocks.keys()) {
          const data = pack(file.blocks[part]!);
          put.run(id, part, data, crc32(data));
          yield;
        }
        let oldest = Infinity,
          count = 0;
        for (const block of file.blocks) {
          oldest = Math.min(oldest, block.oldest);
          count += block.rows.length;
        }
        for (const row of file.tail?.values() ?? []) if (row) oldest = Math.min(oldest, row.at);
        const cursor = file.cursor?.expired.overflowed ? undefined : file.cursor;
        const header: Header = {
          speeds: true,
          stamp: file.stamp,
          cursor: cursor && { ...cursor, expired: cursor.expired.save() },
          since: file.since,
          oldest: oldest === Infinity ? null : oldest,
          tail: file.tail && [...file.tail],
          parts: file.blocks.length,
          count,
        };
        const data = JSON.stringify(header);
        update.run(data, crc32(data), id);
      }
      yield;
    }
  }

  async save(
    agent: string,
    changes: Map<string, CacheChange | undefined>,
    signal: AbortSignal,
    clearJournal = false,
  ) {
    if (!changes.size || signal.aborted || !this.#allowed(agent)) return;
    const db = this.#open(true);
    if (!db) return;
    try {
      const work = this.#write(db, agent, changes);
      while (!signal.aborted && this.#db === db) {
        if (!this.#allowed(agent)) {
          this.forget(agent);
          return;
        }
        const done = inTransaction(db, () => {
          const start = performance.now();
          do {
            if (work.next().done) return true;
          } while (performance.now() - start < 2);
          return false;
        });
        if (done) {
          if (clearJournal) db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
          return;
        }
        await setImmediate();
      }
    } catch {
      this.#discard();
    }
  }
}
