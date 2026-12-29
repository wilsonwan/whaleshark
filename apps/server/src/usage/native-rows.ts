import { setImmediate } from "node:timers/promises";
import { crc32 } from "node:zlib";
import type { NativeUsage, UsageRows } from "./native-log.ts";
import type { FilePosition, FileUsage, Stamp } from "./native-reader.ts";

const oldestFirst = (a: NativeUsage, b: NativeUsage) => a.at - b.at;

function requestBit(key: string) {
  return 1 << (crc32(key) & 31);
}

function currentRow(file: FilePosition, key: string, row: NativeUsage | null, since: number) {
  if (row && row.at >= since) return row;
  const last = file.tail?.get(key);
  if (last && last.at >= since) {
    file.cursor = undefined;
    return last;
  }
  if (file.cursor) file.cursor.expiredMask |= requestBit(key);
}

export class RowBlock {
  keys: string[] = [];
  rows: NativeUsage[] = [];
  oldest = Infinity;
  firstKey = "";
  lastKey = "";
  #length = 0;

  get full() {
    return this.rows.length >= 512 || this.#length >= 128 * 1024;
  }

  push(key: string, row: NativeUsage) {
    if (!this.firstKey || key < this.firstKey) this.firstKey = key;
    if (key > this.lastKey) this.lastKey = key;
    this.keys.push(key);
    this.rows.push(row);
    this.oldest = Math.min(this.oldest, row.at);
    this.#length += key.length + row.session.length + row.cwd.length + (row.model?.length ?? 0);
  }

  revised(since: number, file: FilePosition, updates?: UsageRows) {
    const kept = new RowBlock();
    for (let i = 0; i < this.keys.length; i++) {
      const key = this.keys[i]!;
      const update = updates?.get(key);
      const row = currentRow(file, key, update === undefined ? this.rows[i]! : update, since);
      updates?.delete(key);
      if (row) kept.push(key, row);
    }
    return kept;
  }
}

export interface SavedFile extends FilePosition {
  since: number;
  blocks: RowBlock[];
}

/** True if an ID in a timestamp tie may have lost its original position to expiry. */
export function needsOriginalOrder(saved: SavedFile, update: FileUsage) {
  const expired = saved.cursor?.expiredMask;
  if (!expired) return false;
  const mayHaveExpired = (key: string) => (expired & requestBit(key)) !== 0;
  const dates = new Map<number, boolean>();
  for (const rows of [update.rows, update.tail]) {
    if (!rows) continue;
    for (const [key, row] of rows) {
      if (!row) continue;
      const match = mayHaveExpired(key);
      const other = dates.get(row.at);
      if (other !== undefined && (other || match)) return true;
      dates.set(row.at, match);
    }
  }
  return saved.blocks.some(({ keys, rows }) =>
    rows.some((row, i) => {
      const match = dates.get(row.at);
      return match !== undefined && (match || mayHaveExpired(keys[i]!));
    }),
  );
}

export interface CacheChange {
  file: SavedFile;
  /** Omit to replace the entire file. An empty set updates just the reader's position. */
  parts?: Set<number>;
}

interface KeyRange {
  first: string;
  last: string;
  keys: string[];
}

function disjointKeys(files: Map<string, SavedFile>) {
  const ranges: KeyRange[] = [];
  for (const file of files.values()) {
    if (file.tail) return;
    for (const { firstKey, lastKey, keys } of file.blocks) {
      if (keys.length) ranges.push({ first: firstKey, last: lastKey, keys });
    }
  }
  ranges.sort((a, b) => (a.first < b.first ? -1 : a.first > b.first ? 1 : 0));
  for (let i = 1; i < ranges.length; i++) if (ranges[i]!.first <= ranges[i - 1]!.last) return;
  return ranges;
}

function expireTail(file: SavedFile, since: number) {
  if (!file.tail) return false;
  let expired = false;
  for (const [key, row] of file.tail) {
    if (row && row.at >= since) continue;
    if (file.blocks.some((block) => block.keys.includes(key))) {
      if (!row) continue;
      file.tail.set(key, null);
    } else file.tail.delete(key);
    expired = true;
  }
  if (!file.tail.size) file.tail = undefined;
  return expired;
}

export class AgentRows {
  files = new Map<string, SavedFile>();
  changes = new Map<string, CacheChange | undefined>();
  rows: NativeUsage[] = [];
  #records = new Map<string, NativeUsage>();
  #ranges: KeyRange[] = [];
  #rebuild = false;
  #appended: NativeUsage[] = [];

  async prepare(
    sources: Map<string, Stamp>,
    since: number,
    signal: AbortSignal,
    restored?: Map<string, SavedFile>,
  ) {
    if (restored) {
      this.files = restored;
      this.#rebuild = true;
    }
    const changed = new Map<string, Stamp>();
    const order = this.files.keys();
    for (const [path, stamp] of sources) {
      const file = this.files.get(path);
      if (file) {
        if (order.next().value !== path) this.#rebuild = true;
        if (file.since > since) {
          file.cursor = undefined;
          changed.set(path, stamp);
          continue;
        }
      }
      if (
        !file ||
        file.stamp.identity !== stamp.identity ||
        file.stamp.size !== stamp.size ||
        file.stamp.modified !== stamp.modified
      )
        changed.set(path, stamp);
      else this.trim(path, file, since);
    }
    for (const path of this.files.keys()) if (!sources.has(path)) this.drop(path);
    await this.finish(sources, signal);
    if (this.rows.length && this.rows[0]!.at < since)
      this.rows = this.rows.filter((row) => row.at >= since);
    return changed;
  }

  #edit(path: string, file: SavedFile) {
    const change = this.changes.get(path);
    if (change) return change;
    const next: CacheChange = { file, parts: new Set() };
    this.changes.set(path, next);
    return next;
  }

  trim(path: string, file: SavedFile, since: number) {
    let empty = false;
    for (let i = 0; i < file.blocks.length; i++) {
      const block = file.blocks[i]!;
      if (block.oldest >= since) continue;
      const kept = block.revised(since, file);
      file.since = since;
      file.blocks[i] = kept;
      if (!kept.rows.length) empty = true;
      this.#edit(path, file).parts?.add(i);
      this.#rebuild = true;
    }
    if (empty) {
      file.blocks = file.blocks.filter((block) => block.rows.length);
      this.changes.set(path, { file });
    }
    if (expireTail(file, since)) {
      file.since = since;
      this.#edit(path, file);
      this.#rebuild = true;
    }
  }

  drop(path: string) {
    this.files.delete(path);
    this.changes.set(path, undefined);
    this.#rebuild = true;
  }

  put(path: string, update: FileUsage, continued: boolean, since: number) {
    const { stamp, tail, rows } = update;
    const previous = continued && this.files.get(path);
    const file: SavedFile = previous || { stamp, since, blocks: [] };
    if (!previous) {
      this.files.set(path, file);
      this.changes.set(path, { file });
      this.#rebuild = true;
    }
    const { parts } = this.#edit(path, file);
    if (previous && (previous.tail || this.#overlaps(rows))) {
      this.#rebuild = true;
      for (let i = 0; i < file.blocks.length && rows.size; i++) {
        const block = file.blocks[i]!;
        if (!block.keys.some((key) => rows.has(key))) continue;
        file.blocks[i] = block.revised(since, update, rows);
        parts?.add(i);
      }
    }
    file.stamp = stamp;
    file.since = since;
    file.cursor = update.cursor;
    file.tail = tail;
    if (tail) this.#rebuild = true;
    const last = this.rows.at(-1)?.at ?? 0;
    for (const [key, value] of rows) {
      const row = currentRow(file, key, value, since);
      if (!row) continue;
      let block = file.blocks.at(-1);
      if (!block || block.full) {
        block = new RowBlock();
        file.blocks.push(block);
      }
      block.push(key, row);
      parts?.add(file.blocks.length - 1);
      if (row.at < last || (row.at === last && this.files.size > 1)) this.#rebuild = true;
      if (!this.#rebuild) {
        this.#appended.push(row);
        this.#records.set(key, row);
      }
    }
    if (previous || tail) this.trim(path, file, since);
  }

  #has(key: string) {
    if (this.#records.has(key)) return true;
    let low = 0,
      high = this.#ranges.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      const range = this.#ranges[mid]!;
      if (key < range.first) high = mid;
      else if (key > range.last) low = mid + 1;
      else return range.keys.includes(key);
    }
    return false;
  }

  #overlaps(rows: UsageRows) {
    for (const key of rows.keys()) if (this.#has(key)) return true;
    return false;
  }

  async finish(sources: Map<string, Stamp>, signal: AbortSignal) {
    if (this.#rebuild) {
      this.#records = new Map();
      const ordered = new Map<string, SavedFile>();
      for (const path of sources.keys()) {
        const file = this.files.get(path);
        if (file) ordered.set(path, file);
      }
      this.files = ordered;
      const ranges = disjointKeys(ordered);
      this.#ranges = ranges ?? [];
      const combined: NativeUsage[] = [];
      let start = performance.now();
      for (const file of ordered.values()) {
        for (const { keys, rows } of file.blocks) {
          if (ranges) combined.push(...rows);
          else {
            for (let i = 0; i < keys.length; i++) {
              const key = keys[i]!;
              if (file.tail?.get(key) !== null) this.#records.set(key, rows[i]!);
            }
          }
          if (performance.now() - start >= 4) {
            await setImmediate();
            if (signal.aborted) return;
            start = performance.now();
          }
        }
        for (const [key, row] of file.tail ?? []) if (row) this.#records.set(key, row);
      }
      this.rows = (ranges ? combined : Array.from(this.#records.values())).sort(oldestFirst);
    } else if (this.#appended.length) {
      this.rows = this.rows.concat(this.#appended.sort(oldestFirst));
    }
    this.#rebuild = false;
    this.#appended = [];
  }
}
