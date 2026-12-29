import { setImmediate } from "node:timers/promises";
import type { UsageSources } from "./native-files.ts";
import type { NativeUsage, UsageRows } from "./native-log.ts";
import type { FilePosition, FileUsage, Stamp } from "./native-reader.ts";
import { revisedRows } from "./native-blocks.ts";

const oldestFirst = (a: NativeUsage, b: NativeUsage) => a.at - b.at;

function currentRow(file: FilePosition, key: string, row: NativeUsage | null, since: number) {
  if (row && row.at >= since) return row;
  const last = file.tail?.get(key);
  if (last && last.at >= since) {
    file.cursor = undefined;
    return last;
  }
  if (row?.agent !== "copilot") file.cursor?.expired.add(key);
}

export class RowBlock {
  keys: string[] = [];
  rows: NativeUsage[] = [];
  uncertainOrder = false;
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
    kept.uncertainOrder = this.uncertainOrder;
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
  uncertainTail?: boolean;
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
  unindexed = new Set<string>();
  rows: NativeUsage[] = [];
  #records = new Map<string, NativeUsage>();
  #ranges: KeyRange[] = [];
  #visits?: string[];
  #rebuild = false;
  #appended: NativeUsage[] = [];

  #publish(rows: NativeUsage[], appended = false) {
    revisedRows(this.rows, rows, appended);
    this.rows = rows;
  }

  async prepare(
    sources: UsageSources,
    since: number,
    signal: AbortSignal,
    restored?: Map<string, SavedFile>,
  ) {
    if (restored) {
      this.files = restored;
      this.#rebuild = true;
    }
    const { stamps, visits } = sources;
    if (
      visits?.length !== this.#visits?.length ||
      visits?.some((path, i) => path !== this.#visits?.[i])
    )
      this.#rebuild = true;
    this.#visits = visits;
    const changed = new Map<string, Stamp>();
    const order = this.files.keys();
    for (const [path, stamp] of stamps) {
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
    for (const path of this.files.keys()) if (!stamps.has(path)) this.drop(path);
    await this.finish(sources, signal);
    if (this.rows.length && this.rows[0]!.at < since)
      this.#publish(this.rows.filter((row) => row.at >= since));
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
    if (file.cursor?.expired.overflowed) this.unindexed.add(path);
  }

  drop(path: string) {
    this.files.delete(path);
    this.unindexed.delete(path);
    this.changes.set(path, undefined);
    this.#rebuild = true;
  }

  put(path: string, update: FileUsage, continued: boolean, since: number, ordered = false) {
    const { stamp, tail, rows } = update;
    const previous = continued && this.files.get(path);
    const file: SavedFile = previous || { stamp, since, blocks: [] };
    if (!previous) {
      this.unindexed.delete(path);
      this.files.set(path, file);
      this.changes.set(path, { file });
      this.#rebuild = true;
    }
    if (update.cursor?.expired.overflowed) this.unindexed.add(path);
    const uncertain = !ordered && this.unindexed.has(path);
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
    file.uncertainTail = !!tail && uncertain;
    if (tail) this.#rebuild = true;
    const last = this.rows.at(-1)?.at ?? 0;
    for (const [key, value] of rows) {
      const row = currentRow(file, key, value, since);
      if (!row) continue;
      let block = file.blocks.at(-1);
      if (!block || block.full || block.uncertainOrder !== uncertain) {
        block = new RowBlock();
        block.uncertainOrder = uncertain;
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

  has = (key: string) => {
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
  };

  #overlaps(rows: UsageRows) {
    for (const key of rows.keys()) if (this.has(key)) return true;
    return false;
  }

  orderConflicts(usage: boolean) {
    const first = new Map<string, number>();
    const ties = new Set<number>();
    let previous: number | undefined;
    for (const { at, cwd } of this.rows) {
      if (!usage) {
        if (!cwd.startsWith("/") || first.has(cwd)) continue;
        first.set(cwd, at);
      }
      if (at === previous) ties.add(at);
      previous = at;
    }
    const paths: string[] = [];
    if (ties.size) {
      for (const path of this.unindexed) {
        const file = this.files.get(path)!;
        if (this.#needsOrder(file, ties, usage ? undefined : first)) paths.push(path);
      }
    }
    return paths;
  }

  #needsOrder(file: SavedFile, ties: Set<number>, first?: Map<string, number>) {
    const byTime = new Map<number, { cwd: string; pending: boolean; tied: boolean }>();
    const check = (key: string, row: NativeUsage, pending: boolean) => {
      const { at, cwd } = this.#records.get(key) ?? row;
      if (!ties.has(at) || (first && first.get(cwd) !== at)) return false;
      const other = byTime.get(at);
      if (!other) {
        byTime.set(at, { cwd, pending, tied: false });
        return false;
      }
      other.pending ||= pending;
      other.tied ||= !first || other.cwd !== cwd;
      return other.pending && other.tied;
    };
    for (const { keys, rows, uncertainOrder } of file.blocks) {
      for (let i = 0; i < keys.length; i++) {
        const key = keys[i]!;
        if (file.tail?.get(key) !== null && check(key, rows[i]!, uncertainOrder)) return true;
      }
    }
    for (const [key, row] of file.tail ?? []) {
      if (!row || file.blocks.some((block) => block.keys.includes(key))) continue;
      if (check(key, row, !!file.uncertainTail)) return true;
    }
    return false;
  }

  async finish(sources: UsageSources, signal: AbortSignal) {
    if (this.#rebuild) {
      this.#records = new Map();
      const ordered = new Map<string, SavedFile>();
      for (const path of sources.stamps.keys()) {
        const file = this.files.get(path);
        if (file) ordered.set(path, file);
      }
      this.files = ordered;
      const ranges = disjointKeys(ordered);
      this.#ranges = ranges ?? [];
      const combined: NativeUsage[] = [];
      let start = performance.now();
      const paths = !ranges && sources.visits ? sources.visits : ordered.keys();
      for (const path of paths) {
        const file = ordered.get(path);
        if (!file) continue;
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
      this.#publish((ranges ? combined : Array.from(this.#records.values())).sort(oldestFirst));
    } else if (this.#appended.length) {
      this.#publish(this.rows.concat(this.#appended.sort(oldestFirst)), true);
    }
    this.#rebuild = false;
    this.#appended = [];
  }
}
