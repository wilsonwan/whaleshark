import { fileMode } from "../private-files.ts";
import { randomBytes } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { preparePrivateFolder } from "../backup.ts";
import { prepareIfPresent, pruneHourly, removeStored, StoredFileScan } from "../stored-files.ts";
import type { SessionClock } from "../timeline.ts";

const maxStoredBytes = 512 * 1024 ** 2;
const maxPerSession = 100;
const keepMs = 24 * 60 * 60_000;
const safeName = /^[\w-]+$/;
const idPattern = /^shot-[0-9a-f]{12}$/;

export const isScreenshotId = (text: string) => idPattern.test(text);

export interface ScreenshotsOptions {
  dataDir: string;
  uid: number | undefined;
  clock: SessionClock;
  log: (line: string) => void;
  fail: (error: unknown) => void;
  /** The most bytes of all that are kept. */
  storedBytes?: number;
}

interface Kept {
  session: string;
  file: string;
  size: number;
  takenAt: number;
}

/** The pictures that agents took of devices or browser pages, each for a day at most, to show them in a proof. */
export class Screenshots {
  readonly #options: ScreenshotsOptions;
  readonly #folder: string;
  #stopPrune?: () => void;

  constructor(options: ScreenshotsOptions) {
    this.#options = options;
    this.#folder = join(options.dataDir, "screenshots");
  }

  start(): void {
    this.#stopPrune = pruneHourly(this.#options, () => this.#prune());
  }

  stop(): void {
    this.#stopPrune?.();
  }

  /** Gives the id of the picture, or undefined when it could not be kept. */
  keep(session: string, picture: Buffer): string | undefined {
    const { uid, clock, log } = this.#options;
    const id = `shot-${randomBytes(6).toString("hex")}`;
    try {
      preparePrivateFolder(this.#folder, uid, "screenshots folder");
      preparePrivateFolder(this.#folderOf(session), uid, "screenshots folder of a session");
      const path = join(this.#folderOf(session), `${clock.now()}.${id}`);
      writeFileSync(path, picture, {
        mode: fileMode(path),
        flag: "wx",
      });
      this.#prune();
      return this.take(session, id) && id;
    } catch {
      log("Cannot keep a screenshot.");
      return undefined;
    }
  }

  /** Undefined when that session has no such picture, or not any more. */
  take(session: string, id: string): Buffer | undefined {
    const folder = this.#folderOf(session);
    if (!isScreenshotId(id) || !existsSync(folder)) return undefined;
    const name = readdirSync(folder).find((each) => each.endsWith(`.${id}`));
    return name === undefined ? undefined : readFileSync(join(folder, name));
  }

  /** Removes the pictures of sessions that were deleted. */
  removeSessions(sessions: readonly string[]): void {
    for (const session of sessions) this.#remove(this.#folderOf(session));
  }

  #folderOf(session: string): string {
    if (!safeName.test(session))
      throw new Error("A session has an id that is no name for a folder");
    return join(this.#folder, session);
  }

  #remove(path: string): void {
    removeStored(path, () => this.#options.log("Cannot remove a picture of a device."));
  }

  #prune(): void {
    const scan = new StoredFileScan(this.#options, "screenshots");
    const { uid, clock, storedBytes = maxStoredBytes } = this.#options;
    if (!prepareIfPresent(this.#folder, uid, "screenshots folder")) return;
    const newest = scan
      .entries(this.#folder)
      .filter((name) => safeName.test(name))
      .flatMap((session) =>
        scan.entries(this.#folderOf(session)).flatMap((name): Kept[] => {
          const file = join(this.#folderOf(session), name);
          const info = scan.inspect(() => statSync(file));
          return info
            ? [{ session, file, size: info.size, takenAt: Number.parseInt(name, 10) }]
            : [];
        }),
      )
      .sort((a, b) => b.takenAt - a.takenAt);
    const counts = new Map<string, number>();
    let bytes = 0;
    for (const { session, file, size, takenAt } of newest) {
      const count = (counts.get(session) ?? 0) + 1;
      counts.set(session, count);
      bytes += size;
      const isYoung = clock.now() - takenAt < keepMs;
      if (!isYoung || (scan.complete && (count > maxPerSession || bytes > storedBytes)))
        this.#remove(file);
    }
  }
}
