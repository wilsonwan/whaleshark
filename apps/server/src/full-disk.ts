import { statfsSync } from "node:fs";
import { dirname, join } from "node:path";
import type { StatementSync, DatabaseSync } from "node:sqlite";
import { errorCode, type MethodName } from "@whaleshark/protocol";
import { MethodError } from "./method-error.ts";
import { PendingStops } from "./pending-stops.ts";
import { MeasuredDatabase } from "./record/statements.ts";

const mebibyte = 1024 * 1024;

/** Below this many free bytes the disk counts as full. */
export const fullBelow = 32 * mebibyte;

/** From this many free bytes on, what waited is written. */
export const roomFrom = 64 * mebibyte;

const lookIntervalMs = 1000;

/**
 * The bytes that this user can still write to the file system of a folder. `Infinity` when that is
 * unknown: some FUSE and network file systems report 0 for all blocks, or cannot be asked.
 */
export function freeSpace(folder: string): number {
  try {
    const { blocks, bavail, bsize } = statfsSync(folder);
    return blocks === 0 ? Infinity : bavail * bsize;
  } catch {
    return Infinity;
  }
}

export interface DiskWatch {
  free: () => number;
  log: (line: string) => void;
  /** Told the error when what waited could not be written, and so is lost. */
  fail: (error: unknown) => void;
}

const reads = /^\s*(?:SELECT|PRAGMA)\b/i;

/**
 * A database that goes on in memory while the disk is full. Its writes then wait in one open
 * transaction, which this connection already reads, and are committed once there is room. They are
 * lost when the process ends before that.
 */
export class PatientDatabase extends MeasuredDatabase {
  #disk: DiskWatch | undefined;
  #timer: NodeJS.Timeout | undefined;
  #waiting = false;
  readonly #spaceChanges = new Set<() => void>();
  #nested = false;
  #stops?: PendingStops;
  #receipts?: PendingStops;

  recoverStops(
    limit: number,
    recover: (ids: Set<string>, receipts: Set<string>) => void,
    queueLimit = 0,
  ): void {
    const path = this.location();
    if (!this.#disk || !path) return recover(new Set(), new Set());
    const stops = new PendingStops(join(dirname(path), "pending-stops"), this.#disk.log);
    const receipts = new PendingStops(join(dirname(path), "pending-receipts"), this.#disk.log);
    recover(stops.load(limit), receipts.load(queueLimit * 3));
    this.#stops = stops;
    this.#receipts = receipts;
    if (!this.#waiting) {
      stops.clear();
      receipts.clear();
    }
  }

  saveReceipt(session: string, entry: string) {
    if (this.#waiting && this.#receipts && !this.#receipts.save([session + ":" + entry]))
      throw storageFull();
  }

  saveStops(ids: string[]): boolean {
    return !this.#waiting || (this.#stops?.save(ids) ?? false);
  }

  onSpaceChange(changed: () => void) {
    this.#spaceChanges.add(changed);
    return () => this.#spaceChanges.delete(changed);
  }

  watchDisk(disk: DiskWatch): void {
    this.#disk = disk;
  }

  /** Whether the disk is full, so that nothing new should be taken. */
  isFull(): boolean {
    this.#look();
    return this.#waiting;
  }

  override exec(sql: string): void {
    this.#look();
    if (!this.#waiting) return super.exec(sql);
    switch (sql) {
      case "BEGIN IMMEDIATE":
        super.exec("SAVEPOINT waiting");
        this.#nested = true;
        return;
      case "COMMIT":
        super.exec("RELEASE waiting");
        this.#nested = false;
        return;
      case "ROLLBACK":
        super.exec("ROLLBACK TO waiting; RELEASE waiting");
        this.#nested = false;
        return;
      default:
        super.exec(sql);
    }
  }

  override prepare(...args: Parameters<MeasuredDatabase["prepare"]>): StatementSync {
    const statement = super.prepare(...args);
    if (reads.test(args[0])) return statement;
    for (const name of ["run", "get", "all"] as const) {
      const run = statement[name] as (...values: unknown[]) => unknown;
      Object.defineProperty(statement, name, {
        value: (...values: unknown[]) => {
          this.#look();
          return run(...values);
        },
      });
    }
    return statement;
  }

  override close(): void {
    clearInterval(this.#timer);
    try {
      if (this.#waiting) this.#commitWaiting();
    } finally {
      this.#waiting = false;
      super.close();
    }
  }

  #look(): void {
    if (!this.#disk || (this.#waiting ? this.#nested : this.isTransaction)) return;
    const free = this.#disk.free();
    if (!this.#waiting && free < fullBelow) this.#wait();
    else if (this.#waiting && free >= roomFrom) this.#writeWaiting();
  }

  #wait(): void {
    super.exec("BEGIN IMMEDIATE");
    // SQLite otherwise writes a large transaction to the disk before its commit.
    super.exec("PRAGMA cache_spill = OFF");
    this.#waiting = true;
    this.#timer = setInterval(() => this.#look(), lookIntervalMs).unref();
    this.#disk?.log("The disk is full, so the server keeps what it would write in memory");
    for (const changed of this.#spaceChanges) changed();
  }

  #commitWaiting(): void {
    super.exec("COMMIT");
    this.#stops?.clear();
    this.#receipts?.clear();
  }

  #writeWaiting(): void {
    clearInterval(this.#timer);
    this.#waiting = false;
    try {
      this.#commitWaiting();
    } catch (error) {
      this.#disk?.fail(error);
      throw error;
    }
    super.exec("PRAGMA cache_spill = ON");
    this.#disk?.log("The disk has room again, and what waited is written");
    for (const changed of this.#spaceChanges) changed();
  }
}

/** The methods that bring something new, which a full disk could lose. */
const bringing = [
  "agents.setLaunch",
  "agents.setSecret",
  "agents.acp",
  "missions.create",
  "missions.update",
  "missions.archive",
  "missions.answer",
  "missions.changeThread",
  "missions.goOn",
  "missions.startThreads",
  "missions.changeTask",
  "missions.addSession",
  "missions.takeOut",
  "missions.keepDecision",
  "missions.pause",
  "missions.restartCoordinator",
  "missions.tellNews",
  "missions.undoRules",
  "missions.writeFile",
  "missions.libraryAdd",
  "missions.libraryFolder",
  "missions.libraryPin",
  "missions.libraryRemove",
  "pages.restore",
  "projects.add",
  "projects.clone",
  "projects.create",
  "projects.rename",
  "projects.setArchived",
  "projects.relocate",
  "projects.setChoices",
  "projects.reviewRepositoryCommand",
  "projects.restoreSecret",
  "projects.setSecret",
  "projects.setVariables",
  "projects.setWorktreeSettings",
  "savedSettings.put",
  "schedules.create",
  "schedules.runNow",
  "schedules.update",
  "sessions.compact",
  "sessions.editQueued",
  "sessions.moveQueued",
  "sessions.restoreQueued",
  "sessions.unqueue",
  "sessions.moveToWorktree",
  "sessions.moveToFolder",
  "sessions.continueWithoutFolder",
  "sessions.setupAfterCleanup",
  "worktrees.cleanCaches",
  "sessions.retryWorktreeSetup",
  "sessions.decideMove",
  "sessions.startMove",
  "sessions.expectMove",
  "sessions.reclaimMove",
  "sessions.suggestName",
  "sessions.rename",
  "sessions.restartAgent",
  "sessions.send",
  "sessions.sendWithSecrets",
  "sessions.sendQueued",
  "sessions.start",
  "sessions.startComparison",
  "sessions.switchAgent",
  "settings.update",
  "titleApi.setKey",
] as const satisfies readonly MethodName[];

export function requireDurableWrite(db: DatabaseSync) {
  if (db instanceof PatientDatabase && db.isFull()) throw storageFull();
}

export function storageFull() {
  return new MethodError(
    errorCode.storageFull,
    "The computer's disk is full. Free some space on it, then try again.",
  );
}

/** Makes the methods that bring something new fail with `storage_full` while the disk is full. */
export function refuseWhenFull<T extends object>(handlers: T, isFull: () => boolean): T {
  const refusing = { ...handlers } as Record<string, unknown>;
  for (const name of bringing) {
    const handler = refusing[name] as ((...args: unknown[]) => unknown) | undefined;
    if (!handler) continue;
    refusing[name] = (...args: unknown[]) => {
      if (isFull()) throw storageFull();
      return handler(...args);
    };
  }
  return refusing as T;
}
