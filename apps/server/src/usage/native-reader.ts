import { hash } from "node:crypto";
import { createReadStream } from "node:fs";
import { basename, dirname } from "node:path";
import { StringDecoder } from "node:string_decoder";
import { createZstdDecompress } from "node:zlib";
import { readDatabase } from "./native-db.ts";
import { UsageLog, type LogState, type UsageRows } from "./native-log.ts";
import { needsOriginalOrder, type SavedFile } from "./native-rows.ts";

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
  expiredMask: number;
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
        expiredMask: cursor?.expiredMask ?? 0,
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
  saved: SavedFile | undefined,
): Promise<{ file: FileUsage; continued: boolean }> {
  const session =
    agent === "copilot"
      ? basename(dirname(path))
      : basename(path).replace(/\.(?:db|jsonl(?:\.zst)?)$/, "");
  if (saved?.cursor && stamp.identity === saved.stamp.identity && stamp.size > saved.stamp.size) {
    const next = new UsageLog(agent, session, since, saved.cursor.state);
    const file = await readLog(path, stamp, next, signal, saved.cursor);
    if (file && !needsOriginalOrder(saved, file)) return { file, continued: true };
    signal.throwIfAborted();
  }
  const log = new UsageLog(agent, session, since);
  if (agent === "antigravity" || agent === "opencode") {
    readDatabase(path, log, since);
    return { file: { stamp, rows: log.rows }, continued: false };
  }
  const file = await readLog(path, stamp, log, signal);
  if (!file) throw new Error("Cannot read usage log");
  return { file, continued: false };
}
