import {
  maxReadSvgBytes,
  mediaPageBytes,
  mediaTypeFor,
  type MissionLibraryEntry,
} from "@whaleshark/protocol";
import { png } from "../pictures";
import type { Failure, MediaSource, SessionSource } from "../sessions";
import { nameOf } from "./library-view";

/** How much of a text is read to show it, and the most that is copied. */
export const maxShownText = 1024 * 1024;
const maxSmallPicture = 5 * 1024 * 1024;
const maxShownPicture = 20 * 1024 * 1024;

/** What a file is shown by. */
export type FileFacts = Pick<
  MissionLibraryEntry,
  "kind" | "path" | "mediaType" | "size" | "version"
>;

const photos: readonly string[] = ["image/png", "image/jpeg", "image/gif", "image/webp"];
const isPhoto = ({ mediaType }: FileFacts) => photos.includes(mediaType ?? "");
const isDrawing = ({ mediaType, size }: FileFacts) =>
  mediaType === "image/svg+xml" && size <= maxReadSvgBytes;

/** How a file is shown when it is opened. */
export type Look = "picture" | "text" | "media" | "none";

export function lookOf(entry: FileFacts): Look {
  if (isPhoto(entry) && entry.size > maxShownPicture) return "none";
  if (isPhoto(entry) || isDrawing(entry)) return "picture";
  if (isText(entry)) return "text";
  return mediaTypeFor(entry.path) ? "media" : "none";
}

/** Whether the row of a file can show a small picture of it. */
export const hasSmallPicture = (entry: FileFacts) =>
  (isPhoto(entry) && entry.size <= maxSmallPicture) || isDrawing(entry);

/** What can be put on the clipboard. */
export function copiesAs(entry: FileFacts): "text" | "picture" | undefined {
  if (entry.kind !== "file") return undefined;
  if (isPhoto(entry)) return entry.size <= maxShownPicture ? "picture" : undefined;
  return isText(entry) && entry.size <= maxShownText ? "text" : undefined;
}

const isText = ({ mediaType }: FileFacts) =>
  /^(?:text\/|application\/json$|image\/svg)/.test(mediaType ?? "");

/** A file that could not be read, with the words for it. */
export class ReadError extends Error {
  readonly failure: Failure;
  constructor(failure: Failure) {
    super(failure.message);
    this.failure = failure;
  }
}

export interface FileOfProject {
  source: SessionSource;
  mission: string;
  entry: MissionLibraryEntry;
}

/** A file to read, wherever it is. */
export interface ReadableFile {
  source: SessionSource;
  media: MediaSource;
  entry: FileFacts;
}

export const ofProject = ({ source, mission, entry }: FileOfProject): ReadableFile => ({
  source,
  media: { mission, file: entry.id },
  entry,
});

/** The first bytes of a file, `most` of them or all. */
export async function readBytes(
  { source, media, entry }: ReadableFile,
  signal?: AbortSignal,
  most = Infinity,
): Promise<Uint8Array<ArrayBuffer>> {
  const length = Math.min(entry.size, most);
  const bytes = new Uint8Array(length);
  for (let offset = 0; offset < length;) {
    signal?.throwIfAborted();
    const part = await source.readMedia(media, {
      offset,
      length: Math.min(mediaPageBytes, length - offset),
      ...(entry.version !== null && { version: entry.version }),
    });
    if (!part.ok) throw new ReadError(part.failure);
    if (!part.value.bytes.length) throw new ReadError({ message: "The file could not be read." });
    bytes.set(part.value.bytes, offset);
    offset += part.value.bytes.length;
  }
  return bytes;
}

/** The text of the bytes, or undefined for bytes that are not one. */
export function textIn(bytes: Uint8Array, isWhole: boolean): string | undefined {
  try {
    const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes, {
      stream: !isWhole,
    });
    return text.includes("\0") ? undefined : text;
  } catch {
    return undefined;
  }
}

export function dataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(new Error("The picture could not be read."));
    reader.readAsDataURL(blob);
  });
}

/** A picture as an address for an `img`. */
export async function pictureOf(file: ReadableFile, signal?: AbortSignal): Promise<string> {
  const bytes = await readBytes(file, signal);
  return dataUrl(new Blob([bytes], { type: file.entry.mediaType ?? "" }));
}

/** Puts a text or a picture on the clipboard. Browsers need it asked for before the file is read. */
export async function copyFile(file: ReadableFile): Promise<void> {
  if (copiesAs(file.entry) === "picture") {
    const picture = pictureOf(file).then(png);
    return navigator.clipboard.write([new ClipboardItem({ "image/png": picture })]);
  }
  const text = readBytes(file).then((bytes) => {
    const read = textIn(bytes, true);
    if (read === undefined) throw new ReadError({ message: "This file is not a text." });
    return read.replace(/^\uFEFF/, "");
  });
  if (typeof ClipboardItem === "undefined") return navigator.clipboard.writeText(await text);
  const blob = text.then((words) => new Blob([words], { type: "text/plain" }));
  return navigator.clipboard.write([new ClipboardItem({ "text/plain": blob })]);
}

/** Saves a file under its name. */
export async function download({ source, media, entry }: ReadableFile): Promise<void> {
  const opened = await source.openMedia(media, nameOf(entry.path), entry.version ?? undefined);
  if (!opened.ok) throw new ReadError(opened.failure);
  try {
    if (!(await opened.value.save())) throw new ReadError({ message: "Could not save the file." });
  } finally {
    opened.value.close();
  }
}
