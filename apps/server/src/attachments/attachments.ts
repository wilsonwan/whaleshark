import { randomUUID } from "node:crypto";
import {
  chmodSync,
  closeSync,
  constants,
  fchmodSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import {
  errorCode,
  maxConnectionUploads,
  maxImageBytes,
  maxMessageAttachmentBytes,
  maxServerUploads,
  maxStoredAttachmentBytes,
  uploadTimeLimitMs,
  type AgentCapabilities,
  type Attachment,
  type ParsedParams,
  type Result,
} from "@whaleshark/protocol";
import type { AdapterAttachment } from "../adapter.ts";
import { preparePrivateFolder } from "../backup.ts";
import type { Transfers } from "../connection.ts";
import { isSystemError, osReason } from "../exit.ts";
import { quote } from "../log.ts";
import { MethodError } from "../method-error.ts";
import { inTransaction } from "../session-store.ts";
import type { SessionClock } from "../timeline.ts";
import { kindOf, signatureLength } from "./kinds.ts";
import { attachmentName, fileNameOf } from "./names.ts";
import { AttachmentStore, publicAttachment, type StoredAttachment } from "./store.ts";

export const attachmentsFolderName = "attachments";

/** How long a pending attachment is kept from its upload, or from its return to pending. */
export const pendingKeepMs = 60 * 60_000;
/** How long a sent attachment is kept from its sending, unless its room is needed. */
export const sentKeepMs = 30 * 24 * 60 * 60_000;
export const pruneIntervalMs = 60 * 60_000;

export interface AttachmentLimits {
  imageBytes: number;
  messageBytes: number;
  connectionUploads: number;
  serverUploads: number;
  uploadMs: number;
  storeBytes: number;
}

export const attachmentLimits: AttachmentLimits = {
  imageBytes: maxImageBytes,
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
  uid: number;
  log: (line: string) => void;
  clock: SessionClock;
  /** Escalates a database error met outside a method, as the server's escalation does. */
  fail: (error: unknown) => void;
  limits?: AttachmentLimits;
  write?: WriteBytes;
}

/** What the sessions do with the attachments of their messages. */
export interface SessionAttachments {
  /**
   * Checks a message's attachments before anything changes, in this order: each names a stored
   * attachment, else `not_found`; each is pending, else `already_sent`; the limit on their total
   * size holds, else `invalid_params`; the agent takes each kind, else `unsupported`.
   */
  check(ids: readonly string[], agent: string, takes: AgentCapabilities): StoredAttachment[];
  /** Links pending attachments to a queue entry. Run it in the caller's transaction. */
  queue(ids: readonly string[], sessionId: string, entryId: string, now: number): void;
  /** Marks attachments sent. Run it in the caller's transaction. */
  send(ids: readonly string[], now: number): void;
  /** The attachments of a queue entry, in its order. */
  ofEntry(sessionId: string, entryId: string): StoredAttachment[];
  /** The attachments of a session's queue entries, by entry. */
  ofSession(sessionId: string): Map<string, StoredAttachment[]>;
  /** Makes a queue entry's attachments pending again. Run it in the caller's transaction. */
  returnEntry(sessionId: string, entryId: string, now: number): void;
  handed(attachments: readonly StoredAttachment[]): AdapterAttachment[];
  /** Keeps attachments from pruning and from making room, until `release` with the same owner. */
  hold(owner: object, ids: readonly string[]): void;
  release(owner: object): void;
}

type PruneReason = "pending" | "sent" | "orphaned" | "missing";

interface Upload {
  id: string;
  name: string;
  size: number;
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

function mebibytes(bytes: number): string {
  return `${bytes / mebibyte} MiB`;
}

function sizeText(bytes: number): string {
  return bytes >= 1024 * mebibyte && bytes % (1024 * mebibyte) === 0
    ? `${bytes / (1024 * mebibyte)} GiB`
    : mebibytes(bytes);
}

/**
 * The attachments stored on this machine: `attachments/` in the data folder, with mode 0700, made
 * and checked by the rules of `logs/`. Each stored attachment is a file of mode 0600 in a folder
 * of its own, named by its id. An upload is written to `<id>.part` beside those folders and moved
 * into its folder once it is whole, before its row is written, so that a crash at any step leaves
 * only what pruning removes. No other entry of the folder is touched.
 */
export class Attachments implements SessionAttachments {
  #options: AttachmentsOptions;
  #limits: AttachmentLimits;
  #write: WriteBytes;
  #store: AttachmentStore;
  #folder: string;
  #uploads = new Set<Upload>();
  #perConnection = new Map<Transfers, number>();
  #heldBy = new Map<object, readonly string[]>();
  #held = new Map<string, number>();
  #pruneTimer: unknown;
  #stopped = false;

  constructor(options: AttachmentsOptions) {
    this.#options = options;
    this.#limits = options.limits ?? attachmentLimits;
    this.#write = options.write ?? ((fd, bytes) => writeSync(fd, bytes));
    this.#store = new AttachmentStore(options.db);
    this.#folder = join(options.dataDir, attachmentsFolderName);
  }

  /** Prunes, and prunes again every hour until `stop`. */
  start(): void {
    this.prune();
    this.#schedulePrune();
  }

  stop(): void {
    this.#stopped = true;
    this.#options.clock.clearTimeout(this.#pruneTimer);
  }

  /**
   * Starts an upload: it registers the transfer before it returns, and resolves once all `size`
   * bytes are stored. It fails at once when a limit does not hold or the transfer is open, and
   * later when the bytes break a limit, time runs out or the file cannot be written.
   */
  upload(
    params: ParsedParams<"attachments.upload">,
    transfers: Transfers,
  ): Promise<Result<"attachments.upload">> {
    const limits = this.#limits;
    if ((this.#perConnection.get(transfers) ?? 0) >= limits.connectionUploads) {
      throw new MethodError(
        errorCode.tooManyUploads,
        `This connection already has ${limits.connectionUploads} uploads open, its most`,
      );
    }
    if (this.#uploads.size >= limits.serverUploads) {
      throw new MethodError(
        errorCode.tooManyUploads,
        `The server already has ${limits.serverUploads} uploads open, its most`,
      );
    }
    const id = randomUUID();
    let settle!: Pick<Upload, "resolve" | "reject">;
    const result = new Promise<Result<"attachments.upload">>((resolve, reject) => {
      settle = { resolve, reject };
    });
    const upload: Upload = {
      id,
      name: attachmentName(params.name),
      size: params.size,
      transfer: params.transfer,
      transfers,
      partial: join(this.#folder, `${id}${partialSuffix}`),
      fd: undefined,
      written: 0,
      head: new Uint8Array(0),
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

  check(ids: readonly string[], agent: string, takes: AgentCapabilities): StoredAttachment[] {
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
    const sent = found.find((attachment) => attachment.state !== "pending");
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
    ] as const) {
      if (!taken && found.some((attachment) => attachment.kind === kind)) {
        throw new MethodError(
          errorCode.unsupported,
          `The agent ${quote(agent, 64)} does not take ${plural}`,
        );
      }
    }
    return found;
  }

  queue(ids: readonly string[], sessionId: string, entryId: string, now: number): void {
    this.#store.queue(ids, sessionId, entryId, now);
  }

  send(ids: readonly string[], now: number): void {
    this.#store.send(ids, now);
  }

  ofEntry(sessionId: string, entryId: string): StoredAttachment[] {
    return this.#store.ofEntry(sessionId, entryId);
  }

  ofSession(sessionId: string): Map<string, StoredAttachment[]> {
    return this.#store.ofSession(sessionId);
  }

  returnEntry(sessionId: string, entryId: string, now: number): void {
    this.#store.returnEntry(sessionId, entryId, now);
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
   * Removes pending attachments past their hour and sent ones past their 30 days, except those a
   * running turn holds, queued ones whose queue entry is gone, rows whose file is gone, and the
   * folders and partial files of this server's naming that no row or running upload names.
   */
  prune(): void {
    const folderMade = this.#checkFolder();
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
        .expired(now - pendingKeepMs, now - sentKeepMs)
        .filter((attachment) => !this.#held.has(attachment.id)),
      (attachment) => (attachment.state === "pending" ? "pending" : "sent"),
    );
    mark(this.#store.orphaned(), () => "orphaned");
    mark(
      rows.filter((attachment) => !this.#isStoredFile(attachment)),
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

  #schedulePrune(): void {
    if (this.#stopped) return;
    this.#pruneTimer = this.#options.clock.setTimeout(() => {
      try {
        this.prune();
      } catch (error) {
        this.#options.fail(error);
      }
      this.#schedulePrune();
    }, pruneIntervalMs);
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
      throw new MethodError(
        errorCode.storageFull,
        `Attachments would take more than ${sizeText(this.#limits.storeBytes)} on this machine, and none can be removed to make room`,
      );
    }
    this.#remove(chosen);
    this.#options.log(`Removed ${chosen.length} sent attachments to make room for an upload`);
  }

  /** Deletes the rows in one transaction, then their folders. */
  #remove(attachments: readonly StoredAttachment[]): void {
    if (attachments.length === 0) return;
    inTransaction(this.#options.db, () => {
      for (const attachment of attachments) this.#store.delete(attachment.id);
    });
    for (const attachment of attachments) this.#removePath(join(this.#folder, attachment.id));
  }

  #removePath(path: string): boolean {
    try {
      rmSync(path, { recursive: true, force: true });
      return true;
    } catch (error) {
      this.#options.log(`Cannot remove an attachment's file: ${osReason(error)}`);
      return false;
    }
  }

  /**
   * Whether the folder exists. One that exists is checked and set to mode 0700 as `logs/` is, and
   * throws an ExitError when it is a link or another user's.
   */
  #checkFolder(): boolean {
    try {
      lstatSync(this.#folder);
    } catch (error) {
      if (isSystemError(error) && error.code === "ENOENT") return false;
    }
    preparePrivateFolder(this.#folder, this.#options.uid, "attachments folder");
    return true;
  }

  #entries(): string[] {
    try {
      return readdirSync(this.#folder);
    } catch (error) {
      this.#options.log(`Cannot read the attachments folder: ${osReason(error)}`);
      return [];
    }
  }

  #isStoredFile(attachment: StoredAttachment): boolean {
    try {
      return lstatSync(join(this.#folder, attachment.id, attachment.file)).isFile();
    } catch {
      return false;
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

  #createPartial(path: string): number {
    let fd: number;
    try {
      fd = openSync(
        path,
        constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
        0o600,
      );
    } catch (error) {
      throw this.#writeError(error);
    }
    try {
      fchmodSync(fd, 0o600);
    } catch (error) {
      closeSync(fd);
      unlinkSync(path);
      throw this.#writeError(error);
    }
    return fd;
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
      for (let offset = 0; offset < data.length;) {
        offset += this.#write(upload.fd as number, data.subarray(offset));
      }
    } catch (error) {
      return this.#fail(
        upload,
        `writing its file failed: ${osReason(error)}`,
        this.#writeError(error),
      );
    }
    if (upload.head.length < signatureLength) {
      const head = new Uint8Array(Math.min(signatureLength, upload.head.length + data.length));
      head.set(upload.head);
      head.set(data.subarray(0, head.length - upload.head.length), upload.head.length);
      upload.head = head;
    }
    upload.written += data.length;
    if (upload.kind === undefined && upload.head.length === signatureLength) {
      if (!this.#decideKind(upload)) return;
    }
    if (upload.written === upload.size) this.#finish(upload);
  }

  #decideKind(upload: Upload): boolean {
    upload.kind = kindOf(upload.head);
    if (upload.kind.kind !== "image" || upload.size <= this.#limits.imageBytes) return true;
    this.#fail(
      upload,
      "it is an image over the limit",
      new MethodError(
        errorCode.invalidParams,
        `An image is at most ${mebibytes(this.#limits.imageBytes)}`,
      ),
    );
    return false;
  }

  #finish(upload: Upload): void {
    if (upload.kind === undefined && !this.#decideKind(upload)) return;
    const kind = upload.kind ?? kindOf(upload.head);
    const file = fileNameOf(upload.name);
    const folder = join(this.#folder, upload.id);
    try {
      const fd = upload.fd as number;
      const { size } = fstatSync(fd);
      if (size !== upload.size) throw new Error(`its file holds ${size} bytes, not ${upload.size}`);
      upload.fd = undefined;
      closeSync(fd);
      mkdirSync(folder, { mode: 0o700 });
      chmodSync(folder, 0o700);
      renameSync(upload.partial, join(folder, file));
    } catch (error) {
      this.#removePath(folder);
      return this.#fail(
        upload,
        `storing its file failed: ${osReason(error)}`,
        this.#writeError(error),
      );
    }
    const attachment: Attachment = {
      id: upload.id,
      kind: kind.kind,
      name: upload.name,
      size: upload.size,
      mediaType: kind.mediaType,
    };
    try {
      inTransaction(this.#options.db, () =>
        this.#store.insert({ ...attachment, file, since: this.#options.clock.now() }),
      );
    } catch (error) {
      this.#removePath(folder);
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
      try {
        closeSync(upload.fd);
      } catch {
        // The partial file is removed either way.
      }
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

  /** Ends an upload once: its timer, its transfer and its place in each count. */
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
      return new MethodError(
        errorCode.storageFull,
        "The disk is full, so the attachment could not be stored",
      );
    }
    return new MethodError(errorCode.internal, "The attachment could not be written");
  }
}
