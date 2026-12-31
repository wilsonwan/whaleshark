import { folderMode, fileMode } from "../private-files.ts";
import { randomUUID } from "node:crypto";
import {
  copyFileSync,
  constants,
  linkSync,
  lstatSync,
  type Stats,
  mkdirSync,
  readdirSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { open } from "node:fs/promises";
import { join } from "node:path";
import {
  errorCode,
  maxProofAdviceLength,
  maxProofTitleLength,
  proofItemSchema,
  type Page,
  type ProofPicture,
  type ProofShows,
} from "@whaleshark/protocol";
import { isSystemError, osReason } from "../exit.ts";
import { preparePrivateFolder, syncFile, syncDirectory } from "../backup.ts";
import { isScreenshotId, type Screenshots } from "../devices/screenshots.ts";
import type { GivenSecrets } from "../given-secrets.ts";
import { readProofPicture, type ImagePage, type ImageStart } from "../images.ts";
import { MethodError } from "../method-error.ts";
import type { Recordings, TakenRecording } from "../recordings/recordings.ts";
import type { SessionStore } from "../session-store.ts";
import { prepareIfPresent, pruneHourly, removeStored, StoredFileScan } from "../stored-files.ts";
import { Timeline, type SessionClock } from "../timeline.ts";
import type { ToolOutcome } from "../tools/catalogue.ts";

const maxStoredBytes = 2 * 1024 ** 3;
const safeName = /^[\w-]+$/;

const cut = (text: string, length: number) => Array.from(text).slice(0, length).join("");

/**
 * With exactly one thing to show: a picture, one before and one after, a page or a recording. A
 * picture is the path of a file, or the id of a screenshot.
 */
export interface ProofInput {
  title: string;
  recommend: string;
  picture?: string | undefined;
  before?: string | undefined;
  after?: string | undefined;
  page?: string | undefined;
  recording?: string | undefined;
}

/** What the server keeps for the agent of a session until a proof shows it. */
export interface ProofSources {
  screenshots?: Pick<Screenshots, "take"> | undefined;
  recordings?: Pick<Recordings, "take" | "forget"> | undefined;
}
/** What the files of a proof hold: bytes, or the path of a file to copy. */
type ProofFiles = Partial<Record<ProofPicture | "video", Buffer | string>>;

const sizeOf = (file: Buffer | string) =>
  typeof file === "string" ? statSync(file).size : file.length;

export interface ProofsOptions {
  dataDir: string;
  uid: number | undefined;
  readPicture(session: string, path: string, signal: AbortSignal): Promise<Buffer>;
  /** Throws a `MethodError` when the session has no such page. */
  findPage(session: string, page: string): Page;
  /** The most bytes of all proofs. */
  proofBytes?: number;
  store: SessionStore;
  timeline: (session: string) => Timeline;
  clock: SessionClock;
  log: (line: string) => void;
  fail: (error: unknown) => void;
}

/** The files of one proof, in a folder of its own in that of its session. */
interface Kept {
  id: string;
  session: string;
  files: Stats[];
  keptAt: number;
}

type Named = Pick<Kept, "id" | "session">;

const fileKey = (file: Stats) => `${file.dev}:${file.ino}`;

function spaceAfter(files: Stats[], counted: Set<string>, space: number): number {
  const extra = files.filter((file) => !counted.has(fileKey(file)));
  for (const file of extra) space -= file.size;
  if (space >= 0) for (const file of extra) counted.add(fileKey(file));
  return space;
}

function videoOf(taken: TakenRecording | undefined): [ProofShows, ProofFiles] {
  if (!taken) throw new MethodError(errorCode.notFound, "This session has no such recording.");
  const { file, poster, ...video } = taken;
  return [
    { kind: "video", ...video },
    { video: file, ...(poster && { picture: poster }) },
  ];
}

/** The proofs that agents show. Their files are copies, so that they stay as they were shown. */
export class Proofs {
  readonly #options: ProofsOptions;
  readonly #folder: string;
  #stopPrune?: () => void;

  constructor(options: ProofsOptions) {
    this.#options = options;
    this.#folder = join(options.dataDir, "proofs");
  }

  start(): void {
    const copies = this.#options.store.db
      .prepare(`WITH RECURSIVE copies(id,copied_from) AS (
        SELECT id,copied_from FROM sessions WHERE copied_from IS NOT NULL
        UNION SELECT c.id,s.copied_from FROM copies c JOIN sessions s ON s.id=c.copied_from
        WHERE s.copied_from IS NOT NULL)
        SELECT id,copied_from FROM copies WHERE id <> copied_from`)
      .all();
    for (const row of copies) {
      try {
        this.copy(String(row.copied_from), String(row.id), true);
      } catch (error) {
        this.#options.log(`Cannot restore proofs of session ${String(row.id)}: ${osReason(error)}`);
      }
    }
    this.#stopPrune = pruneHourly(this.#options, () => this.#prune());
  }

  stop(): void {
    this.#stopPrune?.();
  }

  copy(from: string, session: string, restore = false): void {
    const source = this.#sessionFolder(from);
    if (!lstatSync(source, { throwIfNoEntry: false })?.isDirectory()) return;
    let available: number | undefined;
    const reserve = (size: number) => {
      if (available === undefined) {
        const scan = new StoredFileScan(this.#options, "proofs");
        const counted = new Set<string>();
        available = this.#limit;
        for (const proof of this.#kept(scan))
          available = spaceAfter(proof.files, counted, available);
        if (!scan.complete)
          throw new MethodError(errorCode.internal, "Cannot check proof storage right now.");
      }
      available -= size;
      if (available < 0)
        throw new MethodError(
          errorCode.storageFull,
          "There is no room for a copy of these proofs.",
        );
    };
    for (const id of readdirSync(source)) {
      const proof = { session, id };
      if (!safeName.test(id) || statSync(this.#folderOf(proof), { throwIfNoEntry: false }))
        continue;
      const item = this.#itemOf(proof);
      const content = item?.content ?? this.#options.store.leftProof(session, id);
      if (
        !content ||
        (content.state === "gone" && (!restore || this.missing(from, id, content.shows)))
      )
        continue;
      const files: ProofFiles = {};
      for (const name of ["picture", "before", "after", "video"] as const) {
        const path = join(source, id, name);
        if (lstatSync(path, { throwIfNoEntry: false })?.isFile()) files[name] = path;
      }
      try {
        this.#keep(proof, files, reserve);
        if (content.state === "gone" && !this.missing(session, id, content.shows)) {
          if (!item) {
            this.#options.store.restoreLeftProof(session, id);
            continue;
          }
          const timeline = this.#options.timeline(session);
          timeline.commit(() =>
            timeline.rewrite(item, { ...item.content, state: "ready" }, this.#options.clock.now()),
          );
        }
      } catch (error) {
        if (restore) this.#remove(proof);
        else this.removeSessions([session]);
        throw error;
      }
    }
  }

  missing(session: string, id: string, shows: ProofShows): boolean {
    if (shows.kind === "prototype" || !safeName.test(id)) return false;
    const folder = this.#folderOf({ session, id });
    const names = shows.kind === "comparison" ? ["before", "after"] : [shows.kind];
    const scan = new StoredFileScan(this.#options, "proofs");
    return names.some(
      (name) =>
        scan.inspect(() => {
          const file = statSync(join(folder, name), { throwIfNoEntry: false });
          return !file?.isFile() || (shows.kind === "video" && file.size !== shows.size);
        }) === true,
    );
  }

  /** Undefined when the session has no such picture. */
  async picture(
    session: string,
    item: string,
    picture: ProofPicture,
    after?: ImageStart,
  ): Promise<ImagePage | undefined> {
    const proof = { id: item, session };
    if (this.#itemOf(proof)?.content.state !== "ready") return undefined;
    const file = await open(join(this.#folderOf(proof), picture)).catch(() => undefined);
    if (!file) return undefined;
    try {
      return await readProofPicture(file, after);
    } finally {
      await file.close();
    }
  }

  /** At most `length` bytes of the video of a proof, fewer only at its end. */
  async readVideo(
    session: string,
    item: string,
    offset: number,
    length: number,
  ): Promise<Uint8Array> {
    const missing = new MethodError(errorCode.notFound, "This video is not kept any more.");
    const proof = { id: item, session };
    const content = this.#itemOf(proof)?.content;
    if (content?.state !== "ready" || content.shows.kind !== "video") throw missing;
    if (offset >= content.shows.size)
      throw new MethodError(errorCode.invalidParams, "The offset is after the end of the video.");
    const bytes = new Uint8Array(Math.min(length, content.shows.size - offset));
    const handle = await open(join(this.#folderOf(proof), "video")).catch((error: unknown) => {
      if (isSystemError(error) && error.code === "ENOENT") throw missing;
      throw error;
    });
    try {
      if ((await handle.stat()).size !== content.shows.size) throw missing;
      const { bytesRead } = await handle.read(bytes, 0, bytes.length, offset);
      return bytes.subarray(0, bytesRead);
    } finally {
      await handle.close();
    }
  }

  async show(
    session: string,
    input: ProofInput,
    secrets: GivenSecrets,
    signal: AbortSignal,
    sources: ProofSources = {},
  ): Promise<ToolOutcome> {
    const proof = { id: randomUUID(), session };
    try {
      const [shows, files] = await this.#read(session, input, signal, sources);
      signal.throwIfAborted();
      const title = cut(secrets.scrub(input.title), maxProofTitleLength);
      const advice = cut(secrets.scrub(input.recommend), maxProofAdviceLength);
      this.#keep(proof, files);
      this.#add(proof, { title, advice, shows });
      if (input.recording !== undefined) sources.recordings?.forget(session, input.recording);
      this.#options.log(`Showed proof ${proof.id} in session ${session}`);
      return { text: "Shown." };
    } catch (error) {
      this.#remove(proof);
      if (!(error instanceof MethodError)) throw error;
      return { error: `${error.code}: ${error.message}` };
    }
  }

  /** Removes the files of sessions that were deleted. */
  removeSessions(sessions: readonly string[]): void {
    for (const session of sessions) this.#removeAt(this.#sessionFolder(session));
  }

  async #read(
    session: string,
    { picture, before, after, page, recording }: ProofInput,
    signal: AbortSignal,
    { screenshots, recordings }: ProofSources,
  ): Promise<[ProofShows, ProofFiles]> {
    if (recording !== undefined) return videoOf(recordings?.take(session, recording));
    const read = async (from: string) => {
      if (!isScreenshotId(from)) return this.#options.readPicture(session, from, signal);
      const taken = screenshots?.take(session, from);
      if (taken) return taken;
      throw new MethodError(errorCode.notFound, `There is no screenshot ${from} any more.`);
    };
    if (page !== undefined) {
      this.#options.findPage(session, page);
      return [{ kind: "prototype", page }, {}];
    }
    if (picture !== undefined) return [{ kind: "picture" }, { picture: await read(picture) }];
    return [{ kind: "comparison" }, { before: await read(before!), after: await read(after!) }];
  }

  #sessionFolder(session: string): string {
    if (!safeName.test(session))
      throw new Error("A session has an id that is no name for a folder");
    return join(this.#folder, session);
  }

  #folderOf({ id, session }: Named): string {
    if (!safeName.test(id)) throw new MethodError(errorCode.notFound, "There is no such proof.");
    return join(this.#sessionFolder(session), id);
  }

  #remove(proof: Named): void {
    this.#removeAt(this.#folderOf(proof));
  }

  #removeAt(path: string): void {
    removeStored(path, () => this.#options.log("Cannot remove the files of a proof."));
  }

  #keep(proof: Named, files: ProofFiles, reserve?: (size: number) => void): void {
    const given = Object.entries(files);
    if (!given.length) return;
    const size = given.reduce((sum, [, bytes]) => sum + sizeOf(bytes), 0);
    if (size > this.#limit)
      throw new MethodError(errorCode.storageFull, "There is no room for this proof.");
    const { uid } = this.#options;
    preparePrivateFolder(this.#folder, uid, "proofs folder");
    preparePrivateFolder(this.#sessionFolder(proof.session), uid, "proofs folder of a session");
    const folder = this.#folderOf(proof);
    mkdirSync(folder, { mode: folderMode(folder) });
    for (const [name, file] of given) {
      const path = join(folder, name);
      if (typeof file === "string") {
        if (reserve) {
          try {
            linkSync(file, path);
            continue;
          } catch (error) {
            if (!isSystemError(error) || error.code === "EEXIST") throw error;
            reserve(sizeOf(file));
          }
        }
        copyFileSync(file, path, constants.COPYFILE_FICLONE | constants.COPYFILE_EXCL);
      } else writeFileSync(path, file, { mode: fileMode(path), flag: "wx" });
      syncFile(path);
    }
    syncDirectory(folder);
    syncDirectory(this.#sessionFolder(proof.session));
    syncDirectory(this.#folder);
    syncDirectory(this.#options.dataDir);
  }

  /** The proofs that have files, the oldest first. */
  #kept(scan: StoredFileScan): Kept[] {
    if (!prepareIfPresent(this.#folder, this.#options.uid, "proofs folder")) return [];
    const kept: Kept[] = [];
    for (const session of scan.entries(this.#folder).filter((name) => safeName.test(name)))
      for (const id of scan.entries(this.#sessionFolder(session))) {
        const folder = join(this.#sessionFolder(session), id);
        const files = scan.inspect(() =>
          readdirSync(folder).map((name) => statSync(join(folder, name))),
        );
        if (!files) continue;
        kept.push({
          id,
          session,
          files,
          keptAt: Math.max(0, ...files.map((file) => file.mtimeMs)),
        });
      }
    return kept.sort((a, b) => a.keptAt - b.keptAt);
  }

  #itemOf({ id, session }: Named) {
    const item = this.#options.store.item(session, id);
    if (!item) return undefined;
    const body: unknown = JSON.parse(item.body);
    const content = proofItemSchema.safeParse(body).data;
    return content && { ...item, time: (body as { time: number }).time, content };
  }

  get #limit(): number {
    return this.#options.proofBytes ?? maxStoredBytes;
  }

  #add(proof: Named, shown: { title: string; advice: string; shows: ProofShows }): void {
    const { store, clock, timeline } = this.#options;
    const record = store.session(proof.session);
    if (!record || record.archivedAt !== null)
      throw new MethodError(errorCode.sessionArchived, "The session is archived.");
    const scan = new StoredFileScan(this.#options, "proofs");
    const kept = this.#ready(scan, proof);
    this.#end(scan.complete ? this.#surplus(kept, proof) : [], proof.session, () =>
      timeline(proof.session).addNow(
        proof.id,
        { kind: "proof", proof: proof.id, ...shown, state: "ready" },
        clock.now(),
      ),
    );
  }

  /** What goes to make room: first what archived sessions hold, the oldest first, and never `added`. */
  #surplus(kept: Kept[], added?: Named): Kept[] {
    const { store } = this.#options;
    const isArchived = ({ session }: Kept) => store.session(session)?.archivedAt !== null;
    const priority = (proof: Kept) => (proof.id === added?.id ? 2 : isArchived(proof) ? 0 : 1);
    const inOrder = kept
      .map((proof) => ({ proof, priority: priority(proof) }))
      .sort((a, b) => a.priority - b.priority);
    const counted = new Set<string>();
    let space = this.#limit;
    const surplus: Kept[] = [];
    for (const { proof } of inOrder.reverse()) {
      space = spaceAfter(proof.files, counted, space);
      if (space < 0) {
        if (proof.id !== added?.id) surplus.push(proof);
        space = 0;
      }
    }
    return surplus;
  }

  /** Takes proofs away in one step with `add`, which adds to the timeline of `session`. */
  #end(ended: readonly Kept[], session?: string, add?: () => void): void {
    const { clock, timeline } = this.#options;
    const items = ended.flatMap((proof) => {
      const item = this.#itemOf(proof);
      return item ? [{ item, timeline: timeline(proof.session) }] : [];
    });
    const timelines = new Set(items.map((each) => each.timeline));
    if (session !== undefined) timelines.add(timeline(session));
    Timeline.commitAll([...timelines], () => {
      for (const { item, timeline: own } of items)
        own.rewrite(item, { ...item.content, state: "gone" }, clock.now());
      add?.();
    });
    for (const proof of ended) this.#remove(proof);
  }

  #ready(scan: StoredFileScan, added?: Named): Kept[] {
    const ready: Kept[] = [];
    for (const proof of this.#kept(scan)) {
      if (
        proof.id === added?.id ||
        this.#itemOf(proof)?.content.state === "ready" ||
        this.#options.store.leftProof(proof.session, proof.id)?.state === "ready"
      )
        ready.push(proof);
      else this.#remove(proof);
    }
    return ready;
  }

  #prune(): void {
    const scan = new StoredFileScan(this.#options, "proofs");
    const ready = this.#ready(scan);
    if (scan.complete) this.#end(this.#surplus(ready));
  }
}
