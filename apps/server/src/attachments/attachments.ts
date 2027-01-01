import { openPrivate } from "../private-files.ts";
import { bestEffort } from "../best-effort.ts";
import { randomUUID } from "node:crypto";
import {
  accessSync,
  closeSync,
  constants,
  lstatSync,
  openSync,
  readFileSync,
  readdirSync,
  readSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import { basename, join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import {
  errorCode,
  maxAudioBytes,
  maxConnectionUploads,
  largeAttachmentLimits,
  legacyAttachmentLimits,
  maxAttachmentNameLength,
  maxFileBytes,
  maxImageBytes,
  maxMessageAttachmentBytes,
  maxMessageAttachments,
  maxServerUploads,
  maxStoredAttachmentBytes,
  uploadTimeLimitMs,
  type Attachment,
  type ParsedParams,
  type Result,
  pendingAttachmentKeepMs,
} from "@whaleshark/protocol";
import type { AdapterAttachment } from "../adapter.ts";
import { preparePrivateFolder } from "../backup.ts";
import type { Transfers } from "../connection.ts";
import { isSystemError, osReason } from "../exit.ts";
import type { FilesSystem } from "../files-system.ts";
import { cutString } from "../item-size.ts";
import { quote } from "../log.ts";
import { MethodError } from "../method-error.ts";
import { inTransaction } from "../session-store.ts";
import {
  createPartial,
  finishPartial,
  prepareIfPresent,
  pruneHourly,
  removeStored,
  writeBytes,
} from "../stored-files.ts";
import type { AdapterCapabilities } from "../adapter.ts";
import type { SessionClock } from "../timeline.ts";
import { CopyError, checkCopy, readSource, type CopyOptions } from "./copy.ts";
import { kindOf, signatureLength } from "./kinds.ts";
import { isWav, wavDurationMs, wavHeaderBytes } from "./wav.ts";
import { attachmentName, fileNameOf } from "./names.ts";
import { AttachmentStore, publicAttachment, type StoredAttachment } from "./store.ts";

export const attachmentsFolderName = "attachments";
export { CopyError };

/** How long a sent attachment is kept from its sending, unless its room is needed. */
export const sentKeepMs = 30 * 24 * 60 * 60_000;

export interface AttachmentLimits {
  fileBytes: number;
  imageBytes: number;
  audioBytes: number;
  messageBytes: number;
  connectionUploads: number;
  serverUploads: number;
  uploadMs: number;
  storeBytes: number;
}

export const attachmentLimits: AttachmentLimits = {
  fileBytes: maxFileBytes,
  imageBytes: maxImageBytes,
  audioBytes: maxAudioBytes,
  messageBytes: maxMessageAttachmentBytes,
  connectionUploads: maxConnectionUploads,
  serverUploads: maxServerUploads,
  uploadMs: uploadTimeLimitMs,
  storeBytes: maxStoredAttachmentBytes,
};

/** Writes bytes to a file descriptor at its position, as `writeSync` does. */
export type WriteBytes = (fd: number, bytes: Uint8Array) => number;

export interface AttachmentsOptions {
  db: DatabaseSync;
  /** The data folder, by its real path. */
  dataDir: string;
  uid: number | undefined;
  log: (line: string) => void;
  clock: SessionClock;
  /** Takes a database error met outside a method, as in a scheduled prune. */
  fail: (error: unknown) => void;
  limits?: AttachmentLimits;
  write?: WriteBytes;
  files?: Pick<FilesSystem, "open" | "realPath">;
}

export interface SessionAttachments {
  checkLimits(ids: readonly string[], limits: typeof largeAttachmentLimits): void;
  importImages(data: readonly string[]): { index: number; attachment: Attachment }[];
  removeFiles(ids: readonly string[]): void;
  /**
   * Checks a message's attachments before anything changes, in this order: each names a stored
   * attachment, else `not_found`; each is pending, or sent with `again` true or listing its id, else `already_sent`; the
   * limit on their total size holds, else `invalid_params`; the agent takes each kind, else
   * `unsupported`.
   */
  check(
    ids: readonly string[],
    agent: string,
    takes: AdapterCapabilities,
    again?: boolean | readonly string[],
  ): StoredAttachment[];
  requireFiles(attachments: readonly StoredAttachment[]): void;
  /** Links new or reused attachments to a queue entry. Run it in the caller's transaction. */
  queue(ids: readonly string[], sessionId: string, entryId: string, now: number): void;
  /** Marks attachments sent. Run it in the caller's transaction. */
  send(ids: readonly string[], now: number): void;
  /** The bytes of a stored recording, in base64. Fails with `not_found` for any other id. */
  read(id: string): Result<"attachments.read">;
  /**
   * At most `maxBytes` of an image from `offset` on, and the size of the whole. It fails with
   * `not_found` for anything else, and for one whose file is gone.
   */
  readImage(id: string, offset: number, maxBytes: number): Promise<{ size: number; bytes: Buffer }>;
  /** The attachments of a queue entry, in its order. */
  ofEntry(sessionId: string, entryId: string): StoredAttachment[];
  /** The attachments of a session's queue entries, by entry. */
  ofSession(sessionId: string): Map<string, StoredAttachment[]>;
  /** Returns previously sent ids and makes the other attachments pending. Run it in the caller's transaction. */
  returnEntry(sessionId: string, entryId: string, now: number): string[];
  handed(attachments: readonly StoredAttachment[]): AdapterAttachment[];
  /** Keeps attachments from pruning and from making room, until `release` with the same owner. */
  hold(owner: object, ids: readonly string[]): void;
  release(owner: object): void;
}

type PruneReason = "pending" | "sent" | "orphaned" | "missing";

interface Upload {
  imageBytes: number;
  id: string;
  name: string;
  size: number;
  audio: boolean;
  transfer: number;
  transfers: Transfers;
  partial: string;
  fd: number | undefined;
  written: number;
  head: Uint8Array;
  kind?: ReturnType<typeof kindOf>;
  timer: unknown;
  done: boolean;
  resolve: (result: Result<"attachments.upload">) => void;
  reject: (error: unknown) => void;
}

const idPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const partialSuffix = ".part";
const mebibyte = 1024 * 1024;

const notWav = () =>
  new MethodError(
    errorCode.invalidParams,
    "A recording is a WAV file with its format and its sound in its first 4 KiB",
  );

function mebibytes(bytes: number): string {
  return `${bytes / mebibyte} MiB`;
}

function sizeText(bytes: number): string {
  if (bytes < mebibyte) return `${bytes} bytes`;
  return bytes >= 1024 * mebibyte && bytes % (1024 * mebibyte) === 0
    ? `${bytes / (1024 * mebibyte)} GiB`
    : mebibytes(bytes);
}

/**
 * Stores attachments under `attachments/` in the data folder, mode 0700: one folder per id holding
 * one file of mode 0600. It touches no entry of that folder outside its own naming.
 */
export class Attachments implements SessionAttachments {
  #options: AttachmentsOptions;
  #limits: AttachmentLimits;
  #write: WriteBytes;
  #store: AttachmentStore;
  #folder: string;
  #uploads = new Set<Upload | Pick<Upload, "id" | "size">>();
  #perConnection = new Map<Transfers, number>();
  #heldBy = new Map<object, readonly string[]>();
  #held = new Map<string, number>();
  #stopPrune?: () => void;

  constructor(options: AttachmentsOptions) {
    this.#options = options;
    this.#limits = options.limits ?? attachmentLimits;
    this.#write = options.write ?? ((fd, bytes) => writeSync(fd, bytes));
    this.#store = new AttachmentStore(options.db);
    this.#folder = join(options.dataDir, attachmentsFolderName);
  }

  /** Prunes, and prunes again every hour until `stop`. */
  start(): void {
    this.#stopPrune = pruneHourly(this.#options, () => this.prune());
  }

  stop(): void {
    this.#stopPrune?.();
  }

  #checkSlot(): void {
    const { serverUploads } = this.#limits;
    if (this.#uploads.size >= serverUploads) {
      throw new CopyError(
        errorCode.tooManyUploads,
        `The server already has ${serverUploads} uploads open, its most`,
      );
    }
  }

  importImages(data: readonly string[]): { index: number; attachment: Attachment }[] {
    const result = [];
    let total = 0;
    for (const [index, encoded] of data.entries()) {
      if (result.length === maxMessageAttachments) break;
      const bytes = Buffer.from(encoded, "base64");
      const size = bytes.length;
      if (
        size > this.#limits.imageBytes ||
        total + size > this.#limits.messageBytes ||
        bytes.toString("base64") !== encoded
      )
        continue;
      const format = kindOf(bytes);
      if (format.kind !== "image" || !format.mediaType) continue;
      const id = randomUUID();
      const attachment = { id, size, ...format, name: "Image." + format.mediaType.slice(6) };
      const partial = join(this.#folder, id + partialSuffix);
      try {
        this.#checkSlot();
        this.#makeRoom(size);
        this.#prepareFolder();
        const fd = this.#createPartial(partial);
        try {
          writeBytes(fd, bytes, this.#write);
        } catch (error) {
          bestEffort(() => closeSync(fd));
          this.#removePath(partial);
          throw this.#writeError(error);
        }
        this.#storePending(attachment, fd, partial);
        result.push({ index, attachment });
        total += size;
      } catch (error) {
        if (!(error instanceof MethodError)) throw error;
      }
    }
    return result;
  }

  async copy(paths: readonly string[], options: CopyOptions): Promise<Attachment[]> {
    const copied: Attachment[] = [];
    const { clock, dataDir, files } = this.#options;
    let total = 0;
    try {
      for (const [index, path] of paths.entries()) {
        checkCopy(options, clock);
        this.#checkSlot();
        const slot = { id: randomUUID(), size: 0 };
        const partial = join(this.#folder, slot.id + partialSuffix);
        let fd: number | undefined;
        this.#uploads.add(slot);
        try {
          const format = await readSource(path, index, {
            ...options,
            clock,
            dataDir,
            files,
            limits: this.#limits,
            total,
            reserve: (size) => {
              this.#makeRoom(size);
              slot.size = size;
              this.#prepareFolder();
              fd = this.#createPartial(partial);
            },
            write: (bytes) => {
              try {
                writeBytes(fd!, bytes, this.#write);
              } catch (error) {
                throw this.#writeError(error);
              }
            },
          });
          checkCopy(options, clock);
          const name =
            cutString(options.scrub(attachmentName(basename(path))), maxAttachmentNameLength) ||
            "attachment";
          const attachment = { ...slot, ...format, name };
          const ready = fd!;
          fd = undefined;
          this.#storePending(attachment, ready, partial);
          copied.push(attachment);
          total += slot.size;
        } finally {
          this.#uploads.delete(slot);
          if (fd !== undefined) {
            const descriptor = fd;
            bestEffort(() => {
              closeSync(descriptor);
            });
            this.#removePath(partial);
          }
        }
      }
      checkCopy(options, clock);
      return copied;
    } catch (error) {
      this.discard(copied.map(({ id }) => id));
      throw error;
    }
  }

  discard(ids: readonly string[]): void {
    const unused = ids
      .map((id) => this.#store.get(id))
      .filter((row): row is StoredAttachment => row?.state === "pending");
    this.#remove(unused);
  }

  stored(id: string): StoredAttachment | undefined {
    return this.#store.get(id);
  }

  /**
   * Forgets an upload that is on no message and that nobody but `owner` holds, and says whether it
   * did. Run it in the caller's transaction, and give its id to `removeFiles` afterwards.
   */
  takeOver(id: string, owner: object): boolean {
    const isHeld = [...this.#heldBy].some(([other, ids]) => other !== owner && ids.includes(id));
    if (isHeld || this.#store.get(id)?.state !== "pending") return false;
    this.#store.delete(id);
    return true;
  }

  /**
   * The ids of files that were sent, for one more message. A file that waits with another message is
   * copied, as a file waits with one message only. `copies` copies each one, for a message that may
   * have to wait.
   */
  again(
    files: readonly Pick<Attachment, "id" | "name">[],
    takes: AdapterCapabilities,
    copies = false,
  ): string[] {
    const found = files.map(({ id, name }) => {
      const stored = this.#store.get(id);
      if (!stored || !this.#isStoredFile(stored, true))
        throw new CopyError(errorCode.notFound, `The file “${name}” is no longer stored`);
      const isTaken = { image: takes.images, file: takes.files, audio: takes.audio }[stored.kind];
      if (!isTaken)
        throw new CopyError(
          errorCode.unsupported,
          `The agent does not take files such as “${name}” here`,
        );
      return stored;
    });
    const ids: string[] = [];
    try {
      for (const file of found)
        ids.push(copies || file.state === "queued" ? this.#copyStored(file) : file.id);
      return ids;
    } catch (error) {
      this.discard(ids);
      throw error;
    }
  }

  #copyStored(attachment: StoredAttachment): string {
    const copy = { ...this.#described(attachment), id: randomUUID() };
    const partial = join(this.#folder, copy.id + partialSuffix);
    this.#makeRoom(copy.size);
    const fd = this.#createPartial(partial);
    try {
      writeBytes(fd, readFileSync(join(this.#folder, attachment.id, attachment.file)), this.#write);
    } catch (error) {
      bestEffort(() => closeSync(fd));
      this.#removePath(partial);
      throw this.#writeError(error);
    }
    this.#storePending(copy, fd, partial);
    return copy.id;
  }

  /**
   * Starts an upload: it registers the transfer before it returns, and resolves once all `size`
   * bytes are stored. It fails at once when a limit does not hold or the transfer is open, and
   * later when the bytes break a limit, time runs out or the file cannot be written.
   */
  upload(
    params: ParsedParams<"attachments.upload">,
    transfers: Transfers,
    negotiated = largeAttachmentLimits,
  ): Promise<Result<"attachments.upload">> {
    const limits = this.#limits;
    const agreed = params.asFile ? legacyAttachmentLimits : negotiated;
    const fileBytes = Math.min(limits.fileBytes, agreed.fileBytes);
    if (params.size > fileBytes)
      throw new MethodError(errorCode.invalidParams, `A file is at most ${mebibytes(fileBytes)}`);
    const audio = params.audio === true;
    if (audio && params.size > limits.audioBytes) {
      throw new MethodError(
        errorCode.invalidParams,
        `A recording is at most ${mebibytes(limits.audioBytes)}`,
      );
    }
    if ((this.#perConnection.get(transfers) ?? 0) >= limits.connectionUploads) {
      throw new MethodError(
        errorCode.tooManyUploads,
        `This connection is at its limit of ${limits.connectionUploads} uploads. Wait for one to finish, then try again.`,
      );
    }
    this.#checkSlot();
    const id = randomUUID();
    let settle!: Pick<Upload, "resolve" | "reject">;
    const result = new Promise<Result<"attachments.upload">>((resolve, reject) => {
      settle = { resolve, reject };
    });
    const upload: Upload = {
      imageBytes: Math.min(limits.imageBytes, agreed.imageBytes),
      id,
      name: attachmentName(params.name),
      size: params.size,
      audio,
      transfer: params.transfer,
      transfers,
      partial: join(this.#folder, `${id}${partialSuffix}`),
      fd: undefined,
      written: 0,
      head: new Uint8Array(0),
      ...(params.asFile && { kind: { kind: "file" as const, mediaType: null } }),
      timer: undefined,
      done: false,
      ...settle,
    };
    const opened = transfers.open(
      params.transfer,
      () => this.#fail(upload, "its connection closed"),
      (data) => this.#receive(upload, data),
    );
    if (!opened) {
      throw new MethodError(
        errorCode.invalidParams,
        `This connection already has an open transfer numbered ${params.transfer}.`,
      );
    }
    try {
      this.#makeRoom(params.size);
      this.#prepareFolder();
      upload.fd = this.#createPartial(upload.partial);
    } catch (error) {
      transfers.close(params.transfer);
      throw error;
    }
    this.#uploads.add(upload);
    this.#perConnection.set(transfers, (this.#perConnection.get(transfers) ?? 0) + 1);
    upload.timer = this.#options.clock.setTimeout(
      () =>
        this.#fail(
          upload,
          `it did not send all its bytes within ${limits.uploadMs / 60_000} minutes`,
          new MethodError(
            errorCode.timedOut,
            `The upload did not send all its bytes within ${limits.uploadMs / 60_000} minutes`,
          ),
        ),
      limits.uploadMs,
    );
    if (params.size === 0) this.#finish(upload);
    return result;
  }

  cancelUpload(transfer: number, transfers: Transfers) {
    for (const upload of this.#uploads) {
      if ("transfers" in upload && upload.transfers === transfers && upload.transfer === transfer) {
        this.#fail(
          upload,
          "cancelled",
          new MethodError(errorCode.requestClosed, "The upload was cancelled."),
        );
        return;
      }
    }
  }

  checkLimits(ids: readonly string[], limits = largeAttachmentLimits) {
    if (ids.length > limits.count)
      throw new MethodError(
        errorCode.invalidParams,
        `A message takes at most ${limits.count} attachments.`,
      );
    let total = 0;
    for (const id of ids) {
      const file = this.#store.get(id);
      if (!file) continue;
      const max =
        file.kind === "image"
          ? limits.imageBytes
          : file.kind === "audio"
            ? this.#limits.audioBytes
            : limits.fileBytes;
      if (file.size > max)
        throw new MethodError(
          errorCode.invalidParams,
          `An attachment exceeds the limit of ${mebibytes(max)}.`,
        );
      total += file.size;
    }
    if (total > limits.messageBytes)
      throw new MethodError(
        errorCode.invalidParams,
        `The attachments of a message are at most ${mebibytes(limits.messageBytes)} together`,
      );
  }

  check(
    ids: readonly string[],
    agent: string,
    takes: AdapterCapabilities,
    again: boolean | readonly string[] = false,
  ): StoredAttachment[] {
    const seen = new Set<string>();
    const found = ids.map((id) => {
      if (seen.has(id)) {
        throw new MethodError(
          errorCode.invalidParams,
          `The message names the attachment ${quote(id, 64)} twice`,
        );
      }
      seen.add(id);
      const attachment = this.#store.get(id);
      if (attachment === undefined) {
        throw new MethodError(errorCode.notFound, `No attachment has the id ${quote(id, 64)}`);
      }
      return attachment;
    });
    const sent = found.find(({ state, id }) => {
      if (state === "pending") return false;
      const reusable = typeof again === "boolean" ? again : again.includes(id);
      return state !== "sent" || !reusable;
    });
    if (sent !== undefined) {
      throw new MethodError(
        errorCode.alreadySent,
        `The attachment ${quote(sent.id, 64)} is already on a message`,
      );
    }
    const total = found.reduce((sum, attachment) => sum + attachment.size, 0);
    if (total > this.#limits.messageBytes) {
      throw new MethodError(
        errorCode.invalidParams,
        `The attachments of a message are at most ${mebibytes(this.#limits.messageBytes)} together`,
      );
    }
    for (const [kind, taken, plural] of [
      ["image", takes.images, "images"],
      ["file", takes.files, "files"],
      ["audio", takes.audio, "recordings"],
    ] as const) {
      if (!taken && found.some((attachment) => attachment.kind === kind)) {
        throw new MethodError(
          errorCode.unsupported,
          `The agent ${quote(agent, 64)} does not take ${plural}`,
        );
      }
    }
    return found.map((attachment) => this.#described(attachment));
  }

  readImage(id: string, offset: number, maxBytes: number) {
    return this.readPart(id, offset, maxBytes, true);
  }

  async readPart(
    id: string,
    offset: number,
    maxBytes: number,
    image = false,
  ): Promise<{ size: number; bytes: Buffer }> {
    const attachment = this.#store.get(id);
    const missing = () =>
      new MethodError(
        errorCode.notFound,
        image ? "This picture is no longer stored." : "This attachment is no longer stored.",
      );
    if (!attachment || (image && attachment.kind !== "image")) throw missing();
    const path = join(this.#folder, attachment.id, attachment.file);
    const file = await openPrivate(path, constants.O_RDONLY).catch(() => {
      throw missing();
    });
    try {
      const { size } = await file.stat();
      if (size !== attachment.size) throw missing();
      const { buffer, bytesRead } = await file.read(Buffer.alloc(maxBytes), 0, maxBytes, offset);
      return { size, bytes: buffer.subarray(0, bytesRead) };
    } finally {
      await file.close();
    }
  }

  read(id: string): Result<"attachments.read"> {
    const attachment = this.#store.get(id);
    const missing = new MethodError(errorCode.notFound, `No recording has the id ${quote(id, 64)}`);
    if (attachment?.kind !== "audio" || attachment.mediaType !== "audio/wav") throw missing;
    try {
      const bytes = readFileSync(join(this.#folder, attachment.id, attachment.file));
      if (bytes.length !== attachment.size) throw missing;
      return { mediaType: attachment.mediaType, data: bytes.toString("base64") };
    } catch {
      throw missing;
    }
  }

  #described(attachment: StoredAttachment): StoredAttachment {
    if (attachment.kind !== "audio") return attachment;
    let fd: number | undefined;
    try {
      fd = openSync(join(this.#folder, attachment.id, attachment.file), "r");
      const durationMs = this.#durationOf(fd, attachment.size);
      return durationMs === undefined ? attachment : { ...attachment, durationMs };
    } catch {
      return attachment;
    } finally {
      if (fd !== undefined) {
        const descriptor = fd;
        bestEffort(() => {
          closeSync(descriptor);
        });
      }
    }
  }

  #durationOf(fd: number, size: number): number | undefined {
    const header = new Uint8Array(Math.min(wavHeaderBytes, size));
    const read = readSync(fd, header, 0, header.length, 0);
    return wavDurationMs(header.subarray(0, read), size);
  }

  queue(ids: readonly string[], sessionId: string, entryId: string, now: number): void {
    this.#store.queue(ids, sessionId, entryId, now);
  }

  send(ids: readonly string[], now: number): void {
    this.#store.send(ids, now);
  }

  ofEntry(sessionId: string, entryId: string): StoredAttachment[] {
    return this.#store.ofEntry(sessionId, entryId).map((row) => this.#described(row));
  }

  ofSession(sessionId: string): Map<string, StoredAttachment[]> {
    const entries = this.#store.ofSession(sessionId);
    for (const [entry, rows] of entries)
      entries.set(
        entry,
        rows.map((row) => this.#described(row)),
      );
    return entries;
  }

  returnEntry(sessionId: string, entryId: string, now: number): string[] {
    return this.#store.returnEntry(sessionId, entryId, now);
  }

  handed(attachments: readonly StoredAttachment[]): AdapterAttachment[] {
    return attachments.map(({ id, kind, name, size, mediaType, file }) => ({
      kind,
      name,
      mediaType,
      size,
      path: join(this.#folder, id, file),
    }));
  }

  hold(owner: object, ids: readonly string[]): void {
    if (ids.length === 0) return;
    this.#heldBy.set(owner, [...(this.#heldBy.get(owner) ?? []), ...ids]);
    for (const id of ids) this.#held.set(id, (this.#held.get(id) ?? 0) + 1);
  }

  release(owner: object): void {
    const ids = this.#heldBy.get(owner);
    if (ids === undefined) return;
    this.#heldBy.delete(owner);
    for (const id of ids) {
      const count = (this.#held.get(id) ?? 0) - 1;
      if (count > 0) this.#held.set(id, count);
      else this.#held.delete(id);
    }
  }

  /**
   * Removes pending attachments older than `pendingAttachmentKeepMs` and sent ones older than `sentKeepMs`,
   * except those a running turn holds. Removes, held or not, queued ones whose entry is gone and
   * non-queued rows whose file is gone. Removes id-named folders and `.part` files that no row or running
   * upload names.
   */
  prune(): void {
    const folderMade = prepareIfPresent(this.#folder, this.#options.uid, "attachments folder");
    const now = this.#options.clock.now();
    const rows = this.#store.all();
    const reasons = new Map<string, { attachment: StoredAttachment; reason: PruneReason }>();
    const mark = (
      attachments: readonly StoredAttachment[],
      reason: (a: StoredAttachment) => PruneReason,
    ) => {
      for (const attachment of attachments) {
        if (!reasons.has(attachment.id))
          reasons.set(attachment.id, { attachment, reason: reason(attachment) });
      }
    };
    mark(
      this.#store
        .expired(now - pendingAttachmentKeepMs, now - sentKeepMs)
        .filter((attachment) => !this.#held.has(attachment.id)),
      (attachment) => (attachment.state === "pending" ? "pending" : "sent"),
    );
    mark(this.#store.orphaned(), () => "orphaned");
    mark(
      rows.filter(
        (attachment) => attachment.state !== "queued" && this.#isStoredFile(attachment) === false,
      ),
      () => "missing",
    );
    this.#remove([...reasons.values()].map(({ attachment }) => attachment));
    const counts = { pending: 0, sent: 0, orphaned: 0, missing: 0, folders: 0, partials: 0 };
    for (const { reason } of reasons.values()) counts[reason]++;
    const named = new Set(rows.filter((row) => !reasons.has(row.id)).map((row) => row.id));
    const uploading = new Set([...this.#uploads].map((upload) => upload.id));
    for (const entry of folderMade ? this.#entries() : []) {
      const partialOf = entry.endsWith(partialSuffix)
        ? entry.slice(0, -partialSuffix.length)
        : undefined;
      const stray =
        partialOf === undefined
          ? idPattern.test(entry) && !named.has(entry)
          : idPattern.test(partialOf) && !uploading.has(partialOf);
      if (stray && this.#removePath(join(this.#folder, entry))) {
        counts[partialOf === undefined ? "folders" : "partials"]++;
      }
    }
    if (Object.values(counts).every((count) => count === 0)) return;
    this.#options.log(
      `Pruned the attachments: ${counts.pending} pending past an hour, ${counts.sent} sent past 30 days, ${counts.orphaned} of queue entries that are gone, ${counts.missing} whose file was gone, ${counts.folders} folders and ${counts.partials} partial uploads that no attachment names`,
    );
  }

  #makeRoom(size: number): void {
    const inProgress = [...this.#uploads].reduce((sum, upload) => sum + upload.size, 0);
    const over = this.#store.storedBytes() + inProgress + size - this.#limits.storeBytes;
    if (over <= 0) return;
    const chosen: StoredAttachment[] = [];
    let freed = 0;
    for (const attachment of this.#store.sentOldestFirst()) {
      if (freed >= over) break;
      if (this.#held.has(attachment.id)) continue;
      chosen.push(attachment);
      freed += attachment.size;
    }
    if (freed < over) {
      throw new CopyError(
        errorCode.storageFull,
        `Attachments would take more than ${sizeText(this.#limits.storeBytes)} on this connection, and none can be removed to make room`,
      );
    }
    this.#remove(chosen);
    this.#options.log(`Removed ${chosen.length} sent attachments to make room for an upload`);
  }

  #remove(attachments: readonly StoredAttachment[]): void {
    if (attachments.length === 0) return;
    inTransaction(this.#options.db, () => {
      for (const attachment of attachments) this.#store.delete(attachment.id);
    });
    for (const attachment of attachments) this.#removePath(join(this.#folder, attachment.id));
  }

  /** Removes the files of attachments whose rows were deleted. */
  removeFiles(ids: readonly string[]): void {
    for (const id of ids) if (idPattern.test(id)) this.#removePath(join(this.#folder, id));
  }

  #removePath(path: string): boolean {
    return removeStored(path, (reason) =>
      this.#options.log(`Cannot remove an attachment's file: ${reason}`),
    );
  }

  #entries(): string[] {
    try {
      return readdirSync(this.#folder);
    } catch (error) {
      this.#options.log(`Cannot read the attachments folder: ${osReason(error)}`);
      return [];
    }
  }

  requireFiles(attachments: readonly StoredAttachment[]): void {
    for (const attachment of attachments) {
      const stored = this.#isStoredFile(attachment, true);
      if (stored === undefined || (!stored && attachment.state === "queued"))
        throw new MethodError(errorCode.failed, "The attachment could not be read");
      if (!stored)
        throw new MethodError(
          errorCode.notFound,
          `No attachment has the id ${quote(attachment.id, 64)}`,
        );
    }
  }

  #isStoredFile(attachment: StoredAttachment, requireRead = false): boolean | undefined {
    const path = join(this.#folder, attachment.id, attachment.file);
    try {
      const stat = lstatSync(path);
      if (!stat.isFile() || stat.size !== attachment.size) return false;
      if (requireRead) accessSync(path, constants.R_OK);
      return true;
    } catch (error) {
      if (isSystemError(error) && error.code === "ENOENT") return false;
      return undefined;
    }
  }

  #createPartial(path: string): number {
    try {
      return createPartial(path);
    } catch (error) {
      throw this.#writeError(error);
    }
  }

  #prepareFolder(): void {
    try {
      preparePrivateFolder(this.#folder, this.#options.uid, "attachments folder");
    } catch (error) {
      this.#options.log(
        `Cannot use the attachments folder: ${error instanceof Error ? error.message : String(error)}`,
      );
      throw new MethodError(errorCode.internal, "The attachment could not be written");
    }
  }

  #receive(upload: Upload, data: Uint8Array): void {
    if (upload.done) return;
    if (upload.written + data.length > upload.size) {
      return this.#fail(
        upload,
        "it sent more bytes than it declared",
        new MethodError(errorCode.invalidParams, "The upload sent more bytes than it declared"),
      );
    }
    try {
      writeBytes(upload.fd as number, data, this.#write);
    } catch (error) {
      return this.#fail(
        upload,
        `writing its file failed: ${osReason(error)}`,
        this.#writeError(error),
      );
    }
    const kept = upload.audio ? wavHeaderBytes : signatureLength;
    if (upload.head.length < kept) {
      const head = new Uint8Array(Math.min(kept, upload.head.length + data.length));
      head.set(upload.head);
      head.set(data.subarray(0, head.length - upload.head.length), upload.head.length);
      upload.head = head;
    }
    upload.written += data.length;
    if (upload.kind === undefined && upload.head.length >= signatureLength) {
      if (!this.#decideKind(upload)) return;
    }
    if (upload.written === upload.size) this.#finish(upload);
  }

  #decideKind(upload: Upload): boolean {
    if (upload.audio) {
      if (isWav(upload.head)) {
        upload.kind = { kind: "audio", mediaType: "audio/wav" };
        return true;
      }
      this.#fail(upload, "it is not a WAV recording", notWav());
      return false;
    }
    upload.kind = kindOf(upload.head);
    if (upload.kind.kind !== "image" || upload.size <= upload.imageBytes) return true;
    this.#fail(
      upload,
      "it is an image over the limit",
      new MethodError(
        errorCode.invalidParams,
        `An image is at most ${mebibytes(upload.imageBytes)}`,
      ),
    );
    return false;
  }

  #storePending(attachment: Attachment, fd: number, partial: string): void {
    const file = fileNameOf(attachment.name);
    const folder = join(this.#folder, attachment.id);
    try {
      finishPartial(fd, attachment.size, partial, join(folder, file), folder);
    } catch (error) {
      this.#removePath(folder);
      this.#removePath(partial);
      throw this.#writeError(error);
    }
    try {
      inTransaction(this.#options.db, () =>
        this.#store.insert({ ...attachment, file, since: this.#options.clock.now() }),
      );
    } catch (error) {
      this.#removePath(folder);
      throw error;
    }
  }

  #finish(upload: Upload): void {
    if (upload.kind === undefined && !this.#decideKind(upload)) return;
    const kind = upload.kind ?? kindOf(upload.head);
    const durationMs = kind.kind === "audio" ? wavDurationMs(upload.head, upload.size) : undefined;
    if (kind.kind === "audio" && durationMs === undefined)
      return this.#fail(upload, "it is not a WAV recording", notWav());
    const attachment: Attachment = {
      id: upload.id,
      kind: kind.kind,
      name: upload.name,
      size: upload.size,
      mediaType: kind.mediaType,
      ...(durationMs !== undefined && { durationMs }),
    };
    try {
      const fd = upload.fd as number;
      upload.fd = undefined;
      this.#storePending(attachment, fd, upload.partial);
    } catch (error) {
      if (error instanceof MethodError) return this.#fail(upload, "storing its file failed", error);
      this.#end(upload);
      this.#options.log(
        `The upload of attachment ${upload.id} failed: its row could not be written`,
      );
      upload.reject(error);
      return;
    }
    this.#end(upload);
    this.#options.log(
      `Stored the attachment ${upload.id}: ${attachment.kind}, ${attachment.size} bytes`,
    );
    upload.resolve({ attachment: publicAttachment(attachment) });
  }

  #fail(upload: Upload, reason: string, error?: MethodError): void {
    if (upload.done) return;
    if (upload.fd !== undefined) {
      const descriptor = upload.fd;
      bestEffort(() => {
        closeSync(descriptor);
      });
      upload.fd = undefined;
    }
    try {
      unlinkSync(upload.partial);
    } catch (unlinkError) {
      if (!isSystemError(unlinkError) || unlinkError.code !== "ENOENT") {
        this.#options.log(
          `Cannot remove the partial upload of attachment ${upload.id}: ${osReason(unlinkError)}`,
        );
      }
    }
    this.#end(upload);
    this.#options.log(`The upload of attachment ${upload.id} failed: ${reason}`);
    upload.reject(
      error ?? new MethodError(errorCode.internal, "The attachment could not be written"),
    );
  }

  #end(upload: Upload): void {
    upload.done = true;
    this.#options.clock.clearTimeout(upload.timer);
    upload.transfers.close(upload.transfer);
    if (!this.#uploads.delete(upload)) return;
    const count = (this.#perConnection.get(upload.transfers) ?? 1) - 1;
    if (count > 0) this.#perConnection.set(upload.transfers, count);
    else this.#perConnection.delete(upload.transfers);
  }

  #writeError(error: unknown): MethodError {
    if (isSystemError(error) && (error.code === "ENOSPC" || error.code === "EDQUOT")) {
      return new CopyError(
        errorCode.storageFull,
        "The disk is full, so the attachment could not be stored",
      );
    }
    return new MethodError(errorCode.internal, "The attachment could not be written");
  }
}
