import { createHash } from "node:crypto";
import type { FileHandle } from "node:fs/promises";
import { isAbsolute, relative, sep } from "node:path";
import {
  errorCode,
  isGitPath,
  maxImagePageBytes,
  maxReadImageBytes,
  maxReadSvgBytes,
  svgMediaType,
  type ImageMediaType,
  type ImagesReadResult,
  type ImageSource,
  type ItemContent,
  type ParsedParams,
} from "@whaleshark/protocol";
import type { Attachments } from "./attachments/attachments.ts";
import { kindOf, signatureLength } from "./attachments/kinds.ts";
import { outsideFolder, type FileCall } from "./files-call.ts";
import type { Files } from "./files-methods.ts";
import { readBytes, withFile } from "./files-read.ts";
import type { OpenFile, OpenFileStat } from "./files-system.ts";
import type { GitReader } from "./git.ts";
import { MethodError } from "./method-error.ts";
import type { Proofs } from "./proofs/proofs.ts";
import type { SessionStore } from "./session-store.ts";
import { drawableSvg } from "./svg.ts";

export interface ImageStart {
  version: string;
  offset: number;
}

export interface ImagePage {
  mediaType: ImagesReadResult["mediaType"];
  version: string;
  size: number;
  bytes: Buffer;
  next: number | null;
}

type Source<K extends ImageSource["kind"]> = Extract<ImageSource, { kind: K }>;

const tooLarge = () =>
  new MethodError(errorCode.tooLarge, "This picture is larger than 10 MB, so it is not shown.");

const changed = () =>
  new MethodError(errorCode.changed, "The picture changed while it was read. Open it again.");

const notInSession = () => new MethodError(errorCode.notFound, "This session has no such picture.");

const notAPicture = () =>
  new MethodError(errorCode.invalidParams, "This file is not a picture that can be shown.");

function imageType(head: Uint8Array): ImageMediaType {
  const { kind, mediaType } = kindOf(head);
  if (kind !== "image" || mediaType === null || mediaType === "audio/wav") {
    throw notAPicture();
  }
  return mediaType;
}

function pageEnd(offset: number, size: number): number {
  if (offset >= size) throw changed();
  return Math.min(size, offset + maxImagePageBytes);
}

const imageLinkStart = /\](?:\(|:)[ \t]*(?:(?:\r\n?|\n)[ \t]*((?:>[ \t]*)*))?<?/g;
const imageLinkEnd = /^(?:[>)\s]|$)/;

function quoteDepth(text: string, at: number): number {
  while (at > 0 && text[at - 1] !== "\n" && text[at - 1] !== "\r") at--;
  const prefix = /^(?:[ \t>]|(?:[-+*]|\d{1,9}[.)])[ \t])*/.exec(text.slice(at))![0];
  return prefix.split(">").length - 1;
}

/** Whether the Markdown `text` gives `address` to a link or an image. */
export function namesAddress(text: string, address: string): boolean {
  for (const start of text.matchAll(imageLinkStart)) {
    const at = start.index + start[0].length;
    if (!text.startsWith(address, at)) continue;
    const markers = start[1];
    if (markers && quoteDepth(text, start.index) !== markers.split(">").length - 1) continue;
    const end = at + address.length;
    if (start[0].endsWith("<") ? text[end] === ">" : imageLinkEnd.test(text.slice(end, end + 1)))
      return true;
  }
  return false;
}

function unescaped(address: string): string {
  return address.replaceAll(/(?:%[0-9a-f]{2})+/gi, (run) => {
    try {
      return decodeURIComponent(run);
    } catch {
      return run;
    }
  });
}

/** The file that the address of a Markdown image names, as a path from `root`, which holds it. */
export function addressedPath(address: string, root: string): string {
  const local = address.replace(/^file:\/\/(?:localhost)?(?=\/)/i, "");
  if (/^[a-z][a-z0-9+.-]+:/i.test(local) || local.startsWith("//")) throw outsideFolder();
  const plain = unescaped(local).replace(/^\/(?=[a-z]:)/i, "");
  const inside = isAbsolute(plain) ? relative(root, plain).split(sep).join("/") : plain;
  const path = inside
    .split("/")
    .filter((part) => part !== "" && part !== ".")
    .join("/");
  if (isAbsolute(inside) || !isGitPath(path)) throw outsideFolder();
  return path;
}

async function svgPage(
  call: FileCall,
  file: OpenFile,
  stat: OpenFileStat,
  version: string,
  after: ImageStart | undefined,
): Promise<ImagePage> {
  const size = Number(stat.size);
  const whole = await readBytes(call, file, 0, Math.min(size, maxReadSvgBytes));
  if (!/^\uFEFF?\s*</.test(whole.toString("utf8", 0, 64))) throw notAPicture();
  if (size > maxReadSvgBytes) {
    throw new MethodError(
      errorCode.tooLarge,
      "This drawing is larger than 1 MB, so it is not shown.",
    );
  }
  if (whole.length !== size) throw changed();
  const drawing = drawableSvg(whole);
  if (drawing === null) {
    throw new MethodError(
      errorCode.invalidParams,
      "This drawing is damaged, or too complex to show.",
    );
  }
  const given = Buffer.from(drawing);
  const offset = after?.offset ?? 0;
  const end = pageEnd(offset, given.length);
  return {
    mediaType: svgMediaType,
    version,
    size: given.length,
    bytes: given.subarray(offset, end),
    next: end === given.length ? null : end,
  };
}

function imageVersion(
  stat: Pick<OpenFileStat, "dev" | "ino" | "size" | "mtimeNs">,
  after: ImageStart | undefined,
): string {
  const version = `${stat.dev}-${stat.ino}-${stat.size}-${stat.mtimeNs}`;
  if (after !== undefined && after.version !== version) throw changed();
  return version;
}

/** Reads one page of the image at `path`, a path inside the call's folder. An SVG is one only with `drawings`. */
export function readImageFile(
  call: FileCall,
  path: string,
  after: ImageStart | undefined,
  drawings = false,
): Promise<ImagePage> {
  return withFile(call, path, async (file, stat) => {
    const version = imageVersion(stat, after);
    const head = await readBytes(call, file, 0, signatureLength);
    if (drawings && kindOf(head).kind !== "image") return svgPage(call, file, stat, version, after);
    const mediaType = imageType(head);
    if (stat.size > maxReadImageBytes) throw tooLarge();
    const size = Number(stat.size);
    const offset = after?.offset ?? 0;
    const end = pageEnd(offset, size);
    const bytes = await readBytes(call, file, offset, end - offset);
    if (bytes.length !== end - offset) throw changed();
    return { mediaType, version, size, bytes, next: end === size ? null : end };
  });
}

export async function readProofPicture(file: FileHandle, after?: ImageStart): Promise<ImagePage> {
  const stat = await file.stat({ bigint: true });
  const version = imageVersion(stat, after);
  if (stat.size > maxReadImageBytes) throw tooLarge();
  const size = Number(stat.size);
  const offset = after?.offset ?? 0;
  const end = pageEnd(offset, size);
  const bytes = Buffer.alloc(end - offset);
  if ((await file.read(bytes, 0, bytes.length, offset)).bytesRead !== bytes.length) throw changed();
  const head = offset === 0 ? bytes : Buffer.alloc(signatureLength);
  if (offset !== 0) await file.read(head, 0, signatureLength, 0);
  return { mediaType: imageType(head), version, size, bytes, next: end === size ? null : end };
}

function pageOf(image: Buffer, after: ImageStart | undefined): ImagePage {
  const mediaType = imageType(image.subarray(0, signatureLength));
  const version = createHash("sha256").update(image).digest("hex").slice(0, 32);
  if (after !== undefined && after.version !== version) throw changed();
  const offset = after?.offset ?? 0;
  const end = pageEnd(offset, image.length);
  return {
    mediaType,
    version,
    size: image.length,
    bytes: image.subarray(offset, end),
    next: end === image.length ? null : end,
  };
}

export interface ImagesOptions {
  attachments: Pick<Attachments, "readImage">;
  files: Pick<Files, "readImage">;
  git: Pick<GitReader, "changedFile">;
  items: Pick<SessionStore, "item">;
  proofs: Pick<Proofs, "picture">;
}

/**
 * Gives the images a session holds. A client names the session and what holds the image, and each
 * call checks that it does.
 */
export class Images {
  readonly #options: ImagesOptions;

  constructor(options: ImagesOptions) {
    this.#options = options;
  }

  async read({ source, after, svg }: ParsedParams<"images.read">): Promise<ImagesReadResult> {
    const { bytes, ...page } = await this.#page(source, after, svg);
    return { ...page, data: bytes.toString("base64") };
  }

  #page(
    source: ImageSource,
    after: ImageStart | undefined,
    svg: boolean | undefined,
  ): Promise<ImagePage> {
    switch (source.kind) {
      case "sent":
        return this.#sent(source, after);
      case "reply":
        return this.#reply(source, after, svg);
      case "file":
        return this.#file(source, after, svg);
      case "change":
        return this.#change(source, after);
      case "proof":
        return this.#proof(source, after);
    }
  }

  #item(session: string, id: string): ItemContent {
    const item = this.#options.items.item(session, id);
    if (item === undefined) throw notInSession();
    return JSON.parse(item.body) as ItemContent;
  }

  async #sent(
    { session, item, attachment }: Source<"sent">,
    after: ImageStart | undefined,
  ): Promise<ImagePage> {
    const message = this.#item(session, item);
    const sent =
      message.kind === "user"
        ? message.attachments?.find(({ id }) => id === attachment)
        : message.kind === "request"
          ? message.answers
              ?.flatMap((answer) => answer.attachments ?? [])
              .find(({ id }) => id === attachment)
          : undefined;
    if (sent?.kind !== "image" || sent.mediaType === null || sent.mediaType === "audio/wav") {
      throw notInSession();
    }
    if (after !== undefined && after.version !== attachment) throw changed();
    const offset = after?.offset ?? 0;
    const { size, bytes } = await this.#options.attachments.readImage(
      attachment,
      offset,
      maxImagePageBytes,
    );
    if (size > maxReadImageBytes) throw tooLarge();
    const end = pageEnd(offset, size);
    if (bytes.length !== end - offset) throw changed();
    const next = end === size ? null : end;
    return { mediaType: sent.mediaType, version: attachment, size, bytes, next };
  }

  async #proof(
    { session, item, picture }: Source<"proof">,
    after?: ImageStart,
  ): Promise<ImagePage> {
    const found = await this.#options.proofs.picture(session, item, picture, after);
    if (!found) throw notInSession();
    return found;
  }

  #reply(
    { session, item, address }: Source<"reply">,
    after: ImageStart | undefined,
    svg: boolean | undefined,
  ): Promise<ImagePage> {
    const message = this.#item(session, item);
    if (message.kind !== "agent" && message.kind !== "notice") throw notInSession();
    if (!namesAddress(message.text, address)) throw notInSession();
    return this.#options.files.readImage(session, (root) => addressedPath(address, root), after, {
      drawings: svg,
    });
  }

  async #file(
    { session, path, version }: Source<"file">,
    after: ImageStart | undefined,
    drawings: boolean | undefined,
  ): Promise<ImagePage> {
    const page = await this.#options.files.readImage(session, () => path, after, { drawings });
    if (page.version !== version) throw changed();
    return page;
  }

  async #change(source: Source<"change">, after: ImageStart | undefined): Promise<ImagePage> {
    const { files, git } = this.#options;
    const found = await git.changedFile(source, maxReadImageBytes, tooLarge);
    return found.kind === "bytes"
      ? pageOf(found.bytes, after)
      : files.readImage(source.session, () => source.path, after, { root: found.root });
  }
}
