import { fileMode } from "../private-files.ts";
import { randomUUID } from "node:crypto";
import { statSync } from "node:fs";
import { open, type FileHandle } from "node:fs/promises";
import { basename, join } from "node:path";
import {
  buildItemSchema,
  errorCode,
  maxBuildAboutLength,
  maxBuildNameLength,
  type BuildItem,
} from "@whaleshark/protocol";
import { preparePrivateFolder } from "../backup.ts";
import type { Files } from "../files-methods.ts";
import type { GivenSecrets } from "../given-secrets.ts";
import { MethodError } from "../method-error.ts";
import type { SessionStore } from "../session-store.ts";
import { prepareIfPresent, pruneHourly, removeStored, StoredFileScan } from "../stored-files.ts";
import { Timeline, type SessionClock } from "../timeline.ts";
import type { ToolOutcome } from "../tools/catalogue.ts";
import { appOf, NotAnApp } from "./apk.ts";

const maxStoredBytes = 4 * 1024 ** 3;

export interface BuildInput {
  name: string;
  about: string;
  path: string;
}

/** A build whose file is there. */
export interface StoredBuild {
  id: string;
  session: string;
  app: string;
  size: number;
  file: string;
}

export interface BuildsOptions {
  dataDir: string;
  uid: number | undefined;
  readBuild: Files["readBuild"];
  /** The most bytes of all builds. */
  buildBytes?: number;
  store: SessionStore;
  timeline: (session: string) => Timeline;
  clock: SessionClock;
  log: (line: string) => void;
  fail: (error: unknown) => void;
}

/** A file, in a folder for each session. */
interface Kept {
  id: string;
  session: string;
  size: number;
  keptAt: number;
}

const ending = ".apk";
const safeName = /^[\w-]+$/;

const cut = (text: string, length: number) => Array.from(text).slice(0, length).join("");

async function write(file: FileHandle, pieces: AsyncIterable<Buffer>): Promise<number> {
  let written = 0;
  for await (const piece of pieces) {
    await file.writeFile(piece);
    written += piece.length;
  }
  return written;
}

/** The builds that agents offer. Each is a copy, so that it stays as it was offered. */
export class Builds {
  readonly #options: BuildsOptions;
  readonly #folder: string;
  readonly #arriving = new Set<string>();
  #stopPrune?: () => void;

  constructor(options: BuildsOptions) {
    this.#options = options;
    this.#folder = join(options.dataDir, "builds");
  }

  start(): void {
    this.#stopPrune = pruneHourly(this.#options, () => this.#prune());
  }

  stop(): void {
    this.#stopPrune?.();
  }

  /** Undefined when some folders could not be checked. */
  keptIds(): Set<string> | undefined {
    const scan = new StoredFileScan(this.#options, "builds");
    const kept = this.#kept(scan);
    return scan.complete ? new Set(kept.map(({ id }) => id)) : undefined;
  }

  /** Throws a `MethodError` when the build is gone or cannot be checked. */
  find(id: string): StoredBuild {
    const scan = new StoredFileScan(this.#options, "builds");
    const kept = this.#kept(scan).find((each) => each.id === id);
    if (!kept && !scan.complete)
      throw new MethodError(
        errorCode.internal,
        "Cannot check this build right now. Try again later.",
      );
    const visible = kept && this.#visible(kept);
    if (!kept || !visible)
      throw new MethodError(errorCode.notFound, "This build is not kept any more.");
    return { ...kept, ...visible, file: this.#fileOf(kept) };
  }

  /** Fewer than `length` bytes come only at the end of the file. */
  async read(id: string, offset: number, length: number): Promise<Uint8Array> {
    const { file, size } = this.find(id);
    if (offset >= size)
      throw new MethodError(errorCode.invalidParams, "The offset is after the end of the build.");
    const bytes = new Uint8Array(Math.min(length, size - offset));
    const handle = await open(file);
    try {
      const { bytesRead } = await handle.read(bytes, 0, bytes.length, offset);
      return bytes.subarray(0, bytesRead);
    } finally {
      await handle.close();
    }
  }

  async offer(
    session: string,
    input: BuildInput,
    secrets: GivenSecrets,
    signal: AbortSignal,
  ): Promise<ToolOutcome> {
    const id = randomUUID();
    this.#arriving.add(id);
    try {
      const { app, size } = await this.#options.readBuild(
        session,
        input.path,
        signal,
        (size, pieces) => this.#keep({ id, session }, size, pieces),
      );
      signal.throwIfAborted();
      const name = cut(secrets.scrub(input.name), maxBuildNameLength);
      const about = cut(secrets.scrub(input.about), maxBuildAboutLength);
      this.#add({ id, session, app, size, name, about });
      this.#options.log(`Offered build ${id} in session ${session}, ${size} bytes`);
      return { text: JSON.stringify({ build: id, app, size }) };
    } catch (error) {
      this.#remove({ id, session });
      if (error instanceof NotAnApp)
        return {
          error: "invalid_params: Give an .apk file, as the build of an Android app makes it.",
        };
      if (!(error instanceof MethodError)) throw error;
      return { error: `${error.code}: ${error.message}` };
    } finally {
      this.#arriving.delete(id);
    }
  }

  /** Removes the files of sessions that were deleted, but not the builds that a copy still shows. */
  removeSessions(sessions: readonly string[]): void {
    const scan = new StoredFileScan(this.#options, "builds");
    const deleted = new Set(sessions);
    const shown = new Set(
      this.#ready(scan)
        .filter(({ session }) => deleted.has(session))
        .map(({ session }) => session),
    );
    if (!scan.complete) return;
    for (const session of sessions)
      if (!shown.has(session)) this.#removeAt(this.#folderOf(session));
  }

  #folderOf(session: string): string {
    if (!safeName.test(session))
      throw new Error("A session has an id that is no name for a folder");
    return join(this.#folder, session);
  }

  #fileOf({ id, session }: Pick<Kept, "id" | "session">): string {
    return join(this.#folderOf(session), id + ending);
  }

  #remove(build: Pick<Kept, "id" | "session">): void {
    this.#removeAt(this.#fileOf(build));
  }

  #removeAt(path: string): void {
    removeStored(path, () => this.#options.log("Cannot remove the file of a build."));
  }

  /** The builds whose files are there, the oldest first. */
  #kept(scan: StoredFileScan, offering?: string): Kept[] {
    if (!prepareIfPresent(this.#folder, this.#options.uid, "builds folder")) return [];
    const kept: Kept[] = [];
    const collect = (session: string) => {
      for (const name of scan.entries(this.#folderOf(session))) {
        const id = basename(name, ending);
        if (this.#arriving.has(id)) continue;
        const file = scan.inspect(() => statSync(join(this.#folderOf(session), name)));
        if (!file) continue;
        const { size, mtimeMs } = file;
        kept.push({ id, session, size, keptAt: mtimeMs });
      }
    };
    if (offering !== undefined) {
      collect(offering);
      if (!scan.complete)
        throw new MethodError(errorCode.internal, "Cannot check the builds of this session.");
    }
    for (const session of scan.entries(this.#folder))
      if (session !== offering && safeName.test(session)) collect(session);
    return kept.sort((a, b) => a.keptAt - b.keptAt);
  }

  #itemOf({ id, session }: Pick<Kept, "id" | "session">) {
    const item = this.#options.store.item(session, id);
    if (!item) return undefined;
    const body: unknown = JSON.parse(item.body);
    const content = buildItemSchema.safeParse(body).data;
    return content && { ...item, time: (body as { time: number }).time, content };
  }

  #visible(build: Kept) {
    const own = this.#itemOf(build)?.content;
    if (own?.state === "ready") return { session: build.session, app: own.app };
    for (const session of this.#options.store.buildSessions(build.id)) {
      const item = this.#itemOf({ session, id: build.id });
      if (item) return { session, app: item.content.app };
    }
    return undefined;
  }

  async #keep(
    build: Pick<Kept, "id" | "session">,
    size: number,
    pieces: AsyncIterable<Buffer>,
  ): Promise<{ app: string; size: number }> {
    if (size > this.#limit)
      throw new MethodError(errorCode.storageFull, "There is no room for this build.");
    const { uid } = this.#options;
    preparePrivateFolder(this.#folder, uid, "builds folder");
    preparePrivateFolder(this.#folderOf(build.session), uid, "builds folder of a session");
    const file = await open(this.#fileOf(build), "wx+", fileMode(this.#fileOf(build)));
    try {
      if ((await write(file, pieces)) !== size)
        throw new MethodError(errorCode.invalidParams, "The file changed while it was read.");
      return { app: await appOf(file, size), size };
    } finally {
      await file.close();
    }
  }

  get #limit(): number {
    return this.#options.buildBytes ?? maxStoredBytes;
  }

  #add({
    id,
    session,
    ...build
  }: Pick<BuildItem, "app" | "size" | "name" | "about"> & Pick<Kept, "id" | "session">): void {
    const { store, clock, timeline } = this.#options;
    const record = store.session(session);
    if (!record || record.archivedAt !== null)
      throw new MethodError(errorCode.sessionArchived, "The session is archived.");
    const scan = new StoredFileScan(this.#options, "builds");
    const kept = this.#ready(scan, session);
    const replaced = new Set(store.readyBuilds(session, build.app));
    const removed = kept.filter(
      (each) =>
        replaced.has(each.id) &&
        store.buildSessions(each.id).length === 1 &&
        (each.session === session || !store.hasLeftBuild(each.id)),
    );
    const others = kept.filter((each) => !removed.includes(each));
    const gone = scan.complete ? this.#surplus(others, build.size) : [];
    this.#end(gone, {
      session,
      replaced,
      add: () =>
        timeline(session).addNow(
          id,
          { kind: "build", build: id, platform: "android", state: "ready", ...build },
          clock.now(),
        ),
    });
    for (const each of removed) this.#remove(each);
  }

  /** What goes to make room for so many bytes: first what archived sessions hold, the oldest first. */
  #surplus(kept: readonly Kept[], extra: number): Kept[] {
    const { store } = this.#options;
    const isArchived = ({ session }: Kept) => store.session(session)?.archivedAt !== null;
    const inOrder = [...kept.filter(isArchived), ...kept.filter((each) => !isArchived(each))];
    let over = inOrder.reduce((sum, { size }) => sum + size, extra) - this.#limit;
    const surplus: Kept[] = [];
    for (const each of inOrder) {
      if (over <= 0) break;
      surplus.push(each);
      over -= each.size;
    }
    return surplus;
  }

  #end(
    gone: readonly Kept[],
    offer?: { session: string; replaced: Set<string>; add: () => void },
  ): void {
    const { clock, timeline } = this.#options;
    const items = gone.flatMap(({ id }) =>
      this.#options.store.buildSessions(id).flatMap((owner) => {
        if (owner === offer?.session && offer.replaced.has(id)) return [];
        const item = this.#itemOf({ session: owner, id });
        return item ? [{ item, timeline: timeline(owner) }] : [];
      }),
    );
    const timelines = new Set(items.map((each) => each.timeline));
    if (offer) timelines.add(timeline(offer.session));
    Timeline.commitAll([...timelines], () => {
      for (const { item, timeline: own } of items)
        own.rewrite(item, { ...item.content, state: "gone" }, clock.now());
      if (!offer) return;
      const { session, replaced, add } = offer;
      for (const id of replaced) {
        const item = this.#itemOf({ id, session });
        if (item)
          timeline(session).rewrite(item, { ...item.content, state: "replaced" }, clock.now());
      }
      add();
    });
    for (const build of gone) this.#remove(build);
  }

  #ready(scan: StoredFileScan, offering?: string): Kept[] {
    return this.#kept(scan, offering).filter((build) => {
      if (this.#visible(build) || this.#options.store.hasLeftBuild(build.id)) return true;
      this.#remove(build);
      return false;
    });
  }

  #prune(): void {
    const scan = new StoredFileScan(this.#options, "builds");
    const offered = this.#ready(scan);
    if (scan.complete) this.#end(this.#surplus(offered, 0));
  }
}
