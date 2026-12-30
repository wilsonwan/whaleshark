import { hash } from "node:crypto";
import { createReadStream } from "node:fs";
import { basename, dirname } from "node:path";
import { StringDecoder } from "node:string_decoder";
import { createZstdDecompress } from "node:zlib";
import { readDatabase } from "./native-db.ts";
import { UsageLog, type LogState, type UsageRows } from "./native-log.ts";
import { ExpiredRequests, type ExpiryPages } from "./native-expired.ts";

export const markers: Record<string, RegExp> = {
  codex: /"(?:session_meta|turn_context|token_count)"/,
  claudecode: /"usage"/,
  pi: /"(?:session|usage)"/,
  copilot: /"session\.(?:start|shutdown)"/,
  grok: /"usage"/,
};

export interface Stamp {
  identity: string;
  size: number;
  modified: string;
}

interface Cursor {
  offset: number;
  fingerprint: string;
  skipping: boolean;
  expired: ExpiredRequests;
  state: LogState;
}

export interface FilePosition {
  stamp: Stamp;
  cursor?: Cursor;
  tail?: UsageRows;
}

export interface FileUsage extends FilePosition {
  rows: UsageRows;
}

const fingerprintBytes = 256;
const chunkBytes = 256 * 1024;
const maxLine = 16 * 1024 * 1024;

function lastBytes(before: Buffer, chunk: Buffer) {
  return chunk.length >= fingerprintBytes
    ? chunk.subarray(-fingerprintBytes)
    : Buffer.concat([before.subarray(chunk.length - fingerprintBytes), chunk]);
}

async function readLog(
  path: string,
  stamp: Stamp,
  log: UsageLog,
  signal: AbortSignal,
  cursor?: Cursor,
): Promise<FileUsage | undefined> {
  const compressed = path.endsWith(".zst");
  const marker = markers[log.agent]!;
  let offset = cursor?.offset ?? 0;
  let probe = Math.min(fingerprintBytes, offset);
  let position = offset - probe;
  let skipping = cursor?.skipping ?? false;
  let previous: Buffer = Buffer.alloc(0);
  let endBytes = previous;
  const decoder = new StringDecoder("utf8");
  const source = createReadStream(path, {
    start: position,
    end: Math.max(0, stamp.size - 1),
    highWaterMark: chunkBytes,
    signal,
  });
  const input = compressed ? source.pipe(createZstdDecompress()) : source;
  if (input !== source) source.on("error", (error) => input.destroy(error));
  let pending = "";
  try {
    for await (const chunk of input as AsyncIterable<Buffer>) {
      if (probe && hash("sha256", chunk.subarray(0, probe)) !== cursor?.fingerprint) return;
      for (let byte = probe; byte < chunk.length;) {
        const boundary = compressed
          ? chunk.length
          : byte + chunkBytes - ((position + byte) % chunkBytes);
        const text = decoder.write(chunk.subarray(byte, boundary));
        byte = Math.min(boundary, chunk.length);
        let start = 0,
          end;
        while ((end = text.indexOf("\n", start)) !== -1) {
          if (!skipping) {
            const line = pending + text.slice(start, end);
            if (marker.test(line)) log.parse(line);
          }
          pending = "";
          skipping = false;
          start = end + 1;
        }
        if (byte === boundary && pending.length + text.length - start > maxLine) skipping = true;
        pending = skipping ? "" : pending + text.slice(start);
      }
      probe = 0;
      if (!compressed) {
        const boundary = skipping ? chunk.length : chunk.lastIndexOf(10) + 1;
        if (boundary) {
          offset = position + boundary;
          endBytes = lastBytes(previous, chunk.subarray(0, boundary));
        }
        previous = lastBytes(previous, chunk);
        position += chunk.length;
      }
    }
    if (position !== stamp.size && !compressed) throw new Error("Incomplete usage log");
    pending += decoder.end();
    const file: FileUsage = { stamp, rows: log.rows };
    if (!compressed) {
      file.cursor = {
        offset,
        fingerprint: hash("sha256", endBytes),
        skipping,
        state: log.state,
        expired: log.expired,
      };
    }
    if (!skipping && pending.length <= maxLine && marker.test(pending)) {
      if (compressed) log.parse(pending);
      else {
        const last = new UsageLog(log.agent, log.session, 0, log.state);
        last.parse(pending);
        if (last.rows.size) file.tail = last.rows;
      }
    }
    return file;
  } finally {
    source.destroy();
  }
}

export async function readFileUsage(
  agent: string,
  path: string,
  stamp: Stamp,
  since: number,
  signal: AbortSignal,
  saved: FilePosition | undefined,
  known: (key: string) => boolean,
  store?: ExpiryPages,
  restoreOrder = false,
): Promise<{ file: FileUsage; continued: boolean }> {
  const session =
    agent === "copilot"
      ? basename(dirname(path))
      : basename(path).replace(/\.(?:db|jsonl(?:\.zst)?)$/, "");
  const database = agent === "antigravity" || agent === "opencode";
  const pages = database || path.endsWith(".zst") ? undefined : store;
  const read = async (log: UsageLog, cursor?: Cursor): Promise<FileUsage | undefined> => {
    if (database) {
      readDatabase(path, log, since);
      return { stamp, rows: log.rows };
    }
    return readLog(path, stamp, log, signal, cursor);
  };
  let cursor =
    !restoreOrder &&
    saved &&
    stamp.identity === saved.stamp.identity &&
    stamp.size > saved.stamp.size
      ? saved.cursor
      : undefined;
  const retained = (key: string) => known(key) || !!saved?.tail?.has(key);
  const fresh = (keep?: (key: string) => boolean) =>
    new UsageLog(agent, session, since, undefined, keep, new ExpiredRequests(pages));
  let log = cursor
    ? new UsageLog(agent, session, since, cursor.state, retained, cursor.expired)
    : fresh(restoreOrder ? retained : undefined);
  let file = await read(log, cursor);
  if (cursor && !file) {
    signal.throwIfAborted();
    cursor = undefined;
    log = fresh();
    file = await read(log);
  }
  if (!file) throw new Error("Cannot read usage log");
  if (restoreOrder) return { file, continued: false };
  const { rows, tail } = file;
  if (
    (!file.cursor && rows.size > 1 && log.expired.overflowed) ||
    (await log.expired.overlaps(rows, signal)) ||
    (tail && (await log.expired.overlaps(tail, signal)))
  ) {
    const keep = (key: string) =>
      !!rows.get(key) || !!tail?.get(key) || (!!cursor && retained(key));
    const ordered = await read(fresh(keep));
    if (!ordered) throw new Error("Cannot read usage log");
    return { file: ordered, continued: false };
  }
  return { file, continued: !!cursor };
}
