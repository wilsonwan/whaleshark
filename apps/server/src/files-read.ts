import {
  errorCode,
  isGitPath,
  maxBuildBytes,
  maxFilePageBytes,
  maxPageHtmlBytes,
  maxReadImageBytes,
  type FileContent,
  type FilesReadResult,
  type ParsedParams,
} from "@whaleshark/protocol";
import { isSystemError } from "./exit.ts";
import { outsideFolder, pathRefusal, type FileCall } from "./files-call.ts";
import type { OpenFile, OpenFileStat } from "./files-system.ts";
import { MethodError } from "./method-error.ts";
import { kindOf } from "./attachments/kinds.ts";

const maxCharacterBytes = 4;
const newline = 0x0a;
const buildPieceBytes = 4 * 1024 * 1024;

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

/** Where the last character that is there in full ends. */
export function wholeCharactersEnd(bytes: Buffer): number {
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
export function readFile(
  call: FileCall,
  params: ParsedParams<"files.read">,
  maxBytes?: number,
  opened?: (path: string) => void,
): Promise<FilesReadResult> {
  return withFile<FilesReadResult>(call, params.path, (file, stat, real) => {
    opened?.(real.toString());
    return readOpenedPage(call, file, stat, params, maxBytes);
  });
}

export async function readOpenedPage(
  call: FileCall,
  file: OpenFile,
  stat: OpenFileStat,
  params: ParsedParams<"files.read"> | ParsedParams<"files.readLinked">,
  maxBytes?: number,
): Promise<FilesReadResult> {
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
  if (maxBytes !== undefined || "item" in params) {
    const after = await call.fs(() => file.stat());
    if (after.size !== stat.size || after.mtimeNs !== stat.mtimeNs)
      throw new MethodError(
        "item" in params ? errorCode.changed : errorCode.invalidParams,
        "The file changed during the read.",
      );
  }
  return { version, size, ...page };
}

export async function readHtmlFile(call: FileCall, path: string): Promise<string> {
  if (!isGitPath(path)) throw outsideFolder();
  return withFile(call, path, async (file, stat, opened) => {
    const html = /\.html?$/;
    if (!html.test(path) || !html.test(opened.toString("latin1"))) {
      throw new MethodError(errorCode.invalidParams, "A page file must end in .html or .htm.");
    }
    const tooLarge = () => new MethodError(errorCode.invalidParams, "A page is at most 4 MiB.");
    if (stat.size > maxPageHtmlBytes) throw tooLarge();
    const bytes = await readBytes(call, file, 0, maxPageHtmlBytes + 1);
    if (bytes.length > maxPageHtmlBytes) throw tooLarge();
    try {
      return strictUtf8.decode(bytes);
    } catch {
      throw new MethodError(errorCode.invalidParams, "The page must be valid UTF-8.");
    }
  });
}

export async function readPictureFile(call: FileCall, path: string): Promise<Buffer> {
  if (!isGitPath(path)) throw outsideFolder();
  return withFile(call, path, async (file, stat) => {
    if (stat.size > maxReadImageBytes)
      throw new MethodError(errorCode.invalidParams, "A picture is at most 10 MiB.");
    const bytes = await readBytes(call, file, 0, Number(stat.size));
    if (kindOf(bytes).kind !== "image")
      throw new MethodError(
        errorCode.invalidParams,
        "Give a picture as a PNG, JPEG, GIF or WebP file.",
      );
    return bytes;
  });
}

/** Reads the file of an app for Android piece by piece, each before the next one is asked for. */
export async function readBuildFile<T>(
  call: FileCall,
  path: string,
  keep: (size: number, pieces: AsyncIterable<Buffer>) => Promise<T>,
): Promise<T> {
  if (!isGitPath(path)) throw outsideFolder();
  return withFile(call, path, (file, stat) => {
    if (stat.size > maxBuildBytes)
      throw new MethodError(errorCode.invalidParams, "A build is at most 1 GiB.");
    const size = Number(stat.size);
    return keep(size, piecesOf(call, file, size));
  });
}

async function* piecesOf(call: FileCall, file: OpenFile, size: number) {
  for (let from = 0; from < size;) {
    const piece = await readBytes(call, file, from, Math.min(buildPieceBytes, size - from));
    if (!piece.length) return;
    from += piece.length;
    yield piece;
  }
}

/** Reads any file piece by piece. The last one is followed by `changed` when others wrote to it. */
export async function readUnchangedFile<T>(
  call: FileCall,
  path: string,
  keep: (size: number, pieces: AsyncIterable<Buffer>) => Promise<T>,
): Promise<T> {
  if (!isGitPath(path)) throw outsideFolder();
  return withFile(call, path, (file, stat) => {
    const size = Number(stat.size);
    async function* pieces() {
      yield* piecesOf(call, file, size);
      const after = await call.fs(() => file.stat());
      if (after.size !== stat.size || after.mtimeNs !== stat.mtimeNs)
        throw new MethodError(errorCode.changed, "The file changed while it was read. Try again.");
    }
    return keep(size, pieces());
  });
}

export async function withFile<T>(
  call: FileCall,
  path: string,
  read: (file: OpenFile, stat: OpenFileStat, opened: Buffer) => Promise<T>,
): Promise<T> {
  const real = await call.resolve(path, "file");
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
    const opened = await call.checkOpened(file);
    const stat = await call.fs(() => file.stat());
    if (stat.kind === "folder") {
      throw new MethodError(errorCode.notAFile, "This is a folder, not a file.");
    }
    if (stat.kind !== "file") throw notRegular();
    return await read(file, stat, opened);
  } finally {
    await file.close().catch(() => {});
  }
}

export async function readBytes(
  call: FileCall,
  file: OpenFile,
  offset: number,
  wanted: number,
): Promise<Buffer> {
  const bytes = Buffer.alloc(wanted);
  let length = 0;
  while (length < wanted) {
    const read = await call.fs(() => file.read(bytes, length, wanted - length, offset + length));
    if (read === 0) break;
    length += read;
  }
  return bytes.subarray(0, length);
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
  const bytes = await readBytes(call, file, offset, wanted);
  const { length } = bytes;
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
