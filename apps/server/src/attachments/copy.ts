import { isAbsolute } from "node:path";
import { errorCode } from "@whaleshark/protocol";
import { systemFiles, type FilesSystem, type OpenFile } from "../files-system.ts";
import { isInside } from "../folders.ts";
import { MethodError } from "../method-error.ts";
import type { SessionClock } from "../timeline.ts";
import type { AttachmentLimits } from "./attachments.ts";
import { kindOf, signatureLength } from "./kinds.ts";

export class CopyError extends MethodError {}

export interface CopyOptions {
  worktree?: string;
  signal: AbortSignal;
  scrub: (text: string) => string;
  check: () => void;
  deadline: number;
}

interface SourceOptions extends CopyOptions {
  files?: Pick<FilesSystem, "open" | "realPath">;
  dataDir: string;
  clock: SessionClock;
  limits: AttachmentLimits;
  total: number;
  reserve: (size: number) => void;
  write: (bytes: Buffer) => void;
}

const cancelled = () => new CopyError("cancelled", "The tool call was cancelled.");
const timedOut = () =>
  new CopyError(errorCode.timedOut, "Attachments must be copied within 60 seconds");

export function checkCopy({ signal, deadline, check }: CopyOptions, clock: SessionClock) {
  if (signal.aborted) throw cancelled();
  if (clock.now() >= deadline) throw timedOut();
  check();
}

export async function readSource(path: string, index: number, options: SourceOptions) {
  const { clock, signal, deadline, worktree, files = systemFiles, dataDir, limits } = options;
  const invalid = (reason: string) =>
    new CopyError("invalid_input", `Attachment ${index + 1} ${reason}`);
  if (!isAbsolute(path)) throw invalid("needs an absolute path");
  if (path.includes("\0")) throw invalid("has a NUL in its path");
  if (Buffer.byteLength(path) > 4096) throw invalid("has a path over 4096 bytes");
  if (options.scrub(path) !== path) throw invalid("has a sensitive path");

  const unreadable = (): never => {
    throw invalid("could not be read");
  };
  const privatePath = (real: string) =>
    isInside(real, dataDir) &&
    !(worktree && worktree !== dataDir && isInside(worktree, dataDir) && isInside(real, worktree));

  let handle: OpenFile | undefined;
  function close() {
    const file = handle;
    handle = undefined;
    return file?.close().catch(() => {});
  }

  let ended = false;
  function check() {
    if (ended) throw timedOut();
    checkCopy(options, clock);
  }

  async function read() {
    const resolved = await files.realPath(Buffer.from(path)).catch(unreadable);
    check();
    if (privatePath(resolved.toString())) throw invalid("is in private data");
    handle = await files.open(resolved).catch(unreadable);
    try {
      check();
      const { kind, size: bytes } = await handle.stat().catch(unreadable);
      check();
      if (kind !== "file") throw invalid("is not a regular file");
      const real = await handle.realPath().catch(unreadable);
      check();
      if (privatePath(real.toString())) throw invalid("is in private data");
      const size = Number(bytes);
      if (size > limits.fileBytes)
        throw invalid(`exceeds the file limit of ${limits.fileBytes} bytes`);
      if (options.total + size > limits.messageBytes)
        throw invalid(`exceeds the message limit of ${limits.messageBytes} bytes`);

      const head = Buffer.allocUnsafe(Math.min(size, signatureLength));
      let position = 0;
      while (position < head.length) {
        const count = await handle
          .read(head, position, head.length - position, position)
          .catch(unreadable);
        check();
        if (!count) throw invalid("changed size while it was being copied");
        position += count;
      }
      const format = kindOf(head);
      if (format.kind === "image" && size > limits.imageBytes)
        throw invalid(`exceeds the image limit of ${limits.imageBytes} bytes`);
      options.reserve(size);
      options.write(head);
      const buffer = Buffer.allocUnsafe(Math.min(64 * 1024, size + 1 - position));
      for (;;) {
        check();
        const length = Math.min(buffer.length, size + 1 - position);
        const count = await handle.read(buffer, 0, length, position).catch(unreadable);
        check();
        position += count;
        if (position > size || (count === 0 && position < size))
          throw invalid("changed size while it was being copied");
        if (!count) return format;
        options.write(buffer.subarray(0, count));
      }
    } finally {
      await close();
    }
  }

  let interrupt!: (reason: CopyError) => void;
  const stopped = new Promise<never>((_, reject) => {
    interrupt = reject;
  });
  const onAbort = () => interrupt(cancelled());
  const timer = clock.setTimeout(() => interrupt(timedOut()), deadline - clock.now());
  signal.addEventListener("abort", onAbort, { once: true });
  try {
    return await Promise.race([read(), stopped]);
  } finally {
    ended = true;
    clock.clearTimeout(timer);
    signal.removeEventListener("abort", onAbort);
    void close();
  }
}
