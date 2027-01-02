import { createHash } from "node:crypto";
import {
  closeSync,
  constants,
  createReadStream,
  fstatSync,
  openSync,
  readSync,
  realpathSync,
} from "node:fs";
import { maxItemBytes, maxSessionMoveBytes } from "@whaleshark/protocol";
import { MoveProblem } from "./session-move-pack.ts";
import { untilAborted } from "./forge-run.ts";
import { createPartial, writeBytes } from "./stored-files.ts";

export function check(value: unknown): asserts value {
  if (!value)
    throw new Error("The session could not be read. It is still here. Try moving it again.");
}

export class MoveSizeError extends MoveProblem {
  readonly bytes: number;
  constructor(bytes: number) {
    super(
      `The move needs ${bytes} bytes. This session is still here. Try leaving the code behind.`,
    );
    this.bytes = bytes;
  }
}

export function limit(bytes: number) {
  if (bytes > maxSessionMoveBytes) throw new MoveSizeError(bytes);
}

export const digestBytes = 32;
/** The longest short reply that an older server sends beside a message. */
export const maxOldReplyLength = 8192;
/** JSON can escape each UTF-16 code unit of such a reply as six bytes. */
const maxRecord = maxItemBytes + 4096 + 6 * maxOldReplyLength;

export class Writer {
  bytes = 0;
  #fd?: number;
  #hash = createHash("sha256");
  #signal?: AbortSignal;

  constructor(path?: string, signal?: AbortSignal) {
    if (path) this.#fd = createPartial(path);
    this.#signal = signal;
  }

  write(data: Uint8Array) {
    this.#signal?.throwIfAborted();
    this.bytes += data.length;
    if (this.#fd === undefined) return;
    limit(this.bytes + digestBytes);
    this.#hash.update(data);
    writeBytes(this.#fd, data);
  }

  record(value: unknown) {
    const data = Buffer.from(JSON.stringify(value));
    check(data.length <= maxRecord);
    const size = Buffer.alloc(4);
    size.writeUInt32BE(data.length);
    this.write(size);
    this.write(data);
  }

  async file(path: string, size: number) {
    if (this.#fd === undefined) {
      this.bytes += size;
      return;
    }
    limit(this.bytes + size + digestBytes);
    check(realpathSync(path) === path);
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const stat = fstatSync(fd);
      check(stat.isFile() && stat.size === size);
      const before = this.bytes;
      for await (const chunk of createReadStream(path, {
        fd,
        autoClose: false,
      }) as AsyncIterable<Buffer>)
        this.write(chunk);
      check(this.bytes === before + size);
    } finally {
      closeSync(fd);
    }
  }

  seal() {
    if (this.#fd !== undefined) writeBytes(this.#fd, this.#hash.digest());
    this.bytes += digestBytes;
  }

  close() {
    if (this.#fd !== undefined) closeSync(this.#fd);
  }
}

export async function spool(
  path: string,
  bytes: number,
  stream: AsyncIterable<Uint8Array>,
  signal: AbortSignal,
) {
  let left = bytes - digestBytes;
  check(left > 0);
  const hash = createHash("sha256");
  const digest = Buffer.alloc(digestBytes);
  const input = stream[Symbol.asyncIterator]();
  const fd = createPartial(path);
  try {
    for (;;) {
      signal.throwIfAborted();
      const next = await untilAborted(input.next(), signal);
      if (next.done) break;
      const data = next.value;
      signal.throwIfAborted();
      check(data.length > 0 && data.length <= left + digestBytes);
      const body = data.subarray(0, Math.max(left, 0));
      hash.update(body);
      writeBytes(fd, body);
      digest.set(data.subarray(body.length), Math.max(-left, 0));
      left -= data.length;
    }
    check(left === -digestBytes && digest.equals(hash.digest()));
  } finally {
    closeSync(fd);
    void input.return?.().catch(() => undefined);
  }
}

export class Reader {
  readonly path: string;
  readonly fd: number;
  readonly size: number;
  offset = 0;
  constructor(path: string) {
    this.path = path;
    this.fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    this.size = fstatSync(this.fd).size;
  }

  read(size: number) {
    check(size >= 0 && size <= maxRecord && this.offset + size <= this.size);
    const data = Buffer.allocUnsafe(size);
    check(readSync(this.fd, data, 0, size, this.offset) === size);
    this.offset += size;
    return data;
  }

  record(): unknown {
    const data = this.read(this.read(4).readUInt32BE());
    return JSON.parse(new TextDecoder("utf8", { fatal: true }).decode(data));
  }

  segment(size: number) {
    const start = this.offset;
    check(Number.isSafeInteger(size) && size >= 0 && start + size <= this.size);
    this.offset += size;
    return { start, end: this.offset - 1 };
  }
}
