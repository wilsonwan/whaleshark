import {
  errorCode,
  maxFilePageBytes,
  type FileContent,
  type FilesReadResult,
  type ParsedParams,
} from "@whaleshark/protocol";
import { isSystemError } from "./exit.ts";
import { pathRefusal, type FileCall } from "./files-call.ts";
import type { OpenFile } from "./files-system.ts";
import { MethodError } from "./method-error.ts";

const maxCharacterBytes = 4;
const newline = 0x0a;

const strictUtf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

function notRegular(): MethodError {
  return new MethodError(errorCode.notAFile, "This is not a regular file, so it cannot be shown.");
}

function isContinuation(byte: number): boolean {
  return (byte & 0xc0) === 0x80;
}

function sequenceLength(lead: number): number {
  if (lead < 0x80) return 1;
  if ((lead & 0xe0) === 0xc0) return 2;
  if ((lead & 0xf0) === 0xe0) return 3;
  if ((lead & 0xf8) === 0xf0) return 4;
  return 1;
}

function wholeCharactersEnd(bytes: Buffer): number {
  for (let back = 1; back <= Math.min(maxCharacterBytes, bytes.length); back++) {
    const byte = bytes[bytes.length - back]!;
    if (isContinuation(byte)) continue;
    return sequenceLength(byte) > back ? bytes.length - back : bytes.length;
  }
  return bytes.length;
}

/**
 * Reads one page of a file a client named, from one handle opened without following a link as
 * its last part and without waiting on a special file: at most 1 MiB, ending after its last line
 * end unless it reaches the end of the file.
 */
export async function readFile(
  call: FileCall,
  params: ParsedParams<"files.read">,
  maxBytes?: number,
): Promise<FilesReadResult> {
  const real = await call.resolve(params.path, "file");
  let file: OpenFile;
  try {
    file = await call.fs((system) => system.open(real));
  } catch (error) {
    // `ELOOP`: the last part became a link after the check. `ENXIO`: a socket.
    if (isSystemError(error) && (error.code === "ELOOP" || error.code === "ENXIO")) {
      throw notRegular();
    }
    throw pathRefusal(error, "file");
  }
  try {
    await call.checkOpened(file);
    const stat = await call.fs(() => file.stat());
    if (stat.kind === "folder") {
      throw new MethodError(errorCode.notAFile, "This is a folder, not a file.");
    }
    if (stat.kind !== "file") throw notRegular();
    const version = `${stat.dev}-${stat.ino}-${stat.size}-${stat.mtimeNs}`;
    const size = Number(stat.size);
    if (maxBytes !== undefined && size > maxBytes) {
      throw new MethodError(errorCode.tooLarge, "The file exceeds the size limit.");
    }
    const offset = params.offset ?? 0;
    if (params.known === version) {
      return { version, size, start: offset, next: null, content: { kind: "unchanged" } };
    }
    const page = await readPage(call, file, offset, size);
    if (maxBytes !== undefined) {
      const after = await call.fs(() => file.stat());
      if (after.size !== stat.size || after.mtimeNs !== stat.mtimeNs)
        throw new MethodError(errorCode.invalidParams, "The file changed during the read.");
    }
    return { version, size, ...page };
  } finally {
    await file.close().catch(() => {});
  }
}

async function readPage(
  call: FileCall,
  file: OpenFile,
  offset: number,
  size: number,
): Promise<{ start: number; next: number | null; content: FileContent }> {
  const empty = { start: offset, next: null, content: { kind: "text" as const, text: "" } };
  if (offset >= size) return empty;
  const wanted = Math.min(maxFilePageBytes + maxCharacterBytes - 1, size - offset);
  const bytes = Buffer.alloc(wanted);
  let length = 0;
  while (length < wanted) {
    const read = await call.fs(() => file.read(bytes, length, wanted - length, offset + length));
    if (read === 0) break;
    length += read;
  }
  let skipped = 0;
  while (
    offset > 0 &&
    skipped < maxCharacterBytes - 1 &&
    skipped < length &&
    isContinuation(bytes[skipped]!)
  ) {
    skipped++;
  }
  const start = offset + skipped;
  const end = Math.min(length, skipped + maxFilePageBytes);
  const page = bytes.subarray(skipped, end);
  const last = end === length && (length < wanted || offset + length >= size);
  const after = (count: number) => (last ? null : start + count);
  if (page.includes(0)) return { start, next: after(page.length), content: { kind: "binary" } };
  let textEnd = page.length;
  if (!last) {
    const lineEnd = page.lastIndexOf(newline);
    textEnd = lineEnd === -1 ? wholeCharactersEnd(page) : lineEnd + 1;
  }
  let text: string;
  try {
    text = strictUtf8.decode(page.subarray(0, textEnd));
  } catch {
    return { start, next: after(page.length), content: { kind: "not-utf8" } };
  }
  return { start, next: after(textEnd), content: { kind: "text", text } };
}
