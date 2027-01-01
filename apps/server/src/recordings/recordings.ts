import { fileMode } from "../private-files.ts";
import { randomUUID } from "node:crypto";
import {
  closeSync,
  existsSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { extname, join } from "node:path";
import {
  maxProofSentences,
  maxProofVideoBytes,
  maxProofVideoMs,
  proofSentencesSchema,
  type Device,
  type DevicePicture,
  type ProofSentence,
} from "@whaleshark/protocol";
import { z } from "zod";
import { preparePrivateFolder } from "../backup.ts";
import type { AgentDevices } from "../devices/agent-devices.ts";
import type { FilmSink } from "../devices/devices.ts";
import type { ScreenSize } from "../devices/scrcpy-stream.ts";
import { isSystemError } from "../exit.ts";
import {
  createPartial,
  prepareIfPresent,
  pruneHourly,
  removeStored,
  StoredFileScan,
  writeBytes,
} from "../stored-files.ts";
import type { SessionClock } from "../timeline.ts";
import { Mp4Writer } from "./mp4.ts";
import { PictureTimes } from "./picture-times.ts";

const maxStoredBytes = 1024 ** 3;
const maxPerSession = 5;
const keepMs = 24 * 60 * 60_000;
const firstPictureMs = 20_000;
const posterMs = 5_000;
/** How long the screen is seen after a sentence began, before the agent acts. */
const beatMs = 800;
/** A person reads aloud about 150 words of about 5 letters a minute. */
const wordMs = 400;
const charactersPerWord = 6;
const shortestSentenceMs = 1_000;

/**
 * A browser film can end when the person stops it, access to either kind of page ends,
 * the desktop app disconnects or the browser gives no more pictures.
 */
export type RecordingEnd =
  | "time"
  | "size"
  | "device"
  | "turn"
  | "person"
  | "share"
  | "agent-page"
  | "app"
  | "browser";

/** Takes what is filmed. */
interface FilmTarget extends Pick<FilmSink, "size" | "picture"> {
  /** The last call, and not after the film was stopped. */
  ended(why: RecordingEnd): void;
}

export interface BrowserFilmTarget extends FilmTarget {
  stoppedByPerson: () => void;
}

/** A film that runs. */
export interface Filmed {
  stop(): void;
  /** A JPEG of its last moment. It may end the film. */
  poster(): Promise<Buffer | undefined>;
}

interface Video extends ScreenSize {
  /** In bytes. */
  size: number;
  /** In milliseconds. */
  duration: number;
  sentences: ProofSentence[];
}

export interface Recording extends Video {
  id: string;
  /** Undefined when the agent ended it. */
  end: RecordingEnd | undefined;
}

export interface TakenRecording extends Video {
  /** The MP4 file. */
  file: string;
  /** A JPEG of the last moment. */
  poster: string | undefined;
}

export interface RecordingsOptions {
  dataDir: string;
  uid: number | undefined;
  devices: () => Pick<AgentDevices, "film" | "poster">;
  clock: SessionClock;
  log: (line: string) => void;
  fail: (error: unknown) => void;
  /** The most bytes of one video. */
  videoBytes?: number;
  /** The most bytes of all that are kept. */
  storedBytes?: number;
}

/** A recording cannot begin, go on or be kept. The message is for the agent. */
export class RecordingRefused extends Error {}

const endings = { video: ".mp4", poster: ".jpg", about: ".json", partial: ".part" } as const;
const notKept = "The recording could not be kept. The disk of this computer may be full.";
const safeName = /^[\w-]+$/;

const aboutSchema = z.object({
  width: z.int(),
  height: z.int(),
  size: z.int(),
  duration: z.int(),
  sentences: proofSentencesSchema,
  endedAt: z.number(),
});

interface Kept extends z.output<typeof aboutSchema> {
  id: string;
  session: string;
}

interface Running {
  id: string;
  session: string;
  fd: number;
  writer: Mp4Writer;
  times: PictureTimes;
  size: ScreenSize | undefined;
  needsFull: boolean;
  startedAt: number | undefined;
  sentences: ProofSentence[];
  /** What goes on when it begins or ends. */
  waiting: Set<() => void>;
  timer: unknown;
  film: Filmed | undefined;
  state: "open" | "closing" | "written" | "dropped";
  finished: Promise<Recording> | undefined;
}

/** How long a person takes to say it, in milliseconds. */
export function spokenMs(text: string): number {
  const words = Math.max(text.split(/\s+/u).length, text.length / charactersPerWord);
  return Math.max(shortestSentenceMs, Math.round(words * wordMs));
}

/** The videos that agents make. One that nobody took is kept for a day. */
export class Recordings {
  readonly #options: RecordingsOptions;
  readonly #folder: string;
  /** Each until the agent was told how it ended. */
  readonly #running = new Map<string, Running>();
  readonly #browserTurns = new Map<string, { stoppedByPerson: boolean }>();
  #stopPrune?: () => void;

  constructor(options: RecordingsOptions) {
    this.#options = options;
    this.#folder = join(options.dataDir, "recordings");
  }

  open(): void {
    this.#stopPrune = pruneHourly(this.#options, () => this.#prune());
  }

  close(): void {
    this.#stopPrune?.();
    for (const running of this.#running.values()) this.#drop(running);
    this.#running.clear();
    this.#browserTurns.clear();
  }

  /**
   * Resolves once the first picture is there. `before` is an earlier recording of the session that
   * ended by itself, when nobody was told so yet.
   */
  async start(
    session: string,
    device: string | undefined,
    signal: AbortSignal,
  ): Promise<{ device: Device; before: Recording | undefined }> {
    let filmed: Device | undefined;
    const before = await this.#start(
      session,
      async (target) => {
        const { devices } = this.#options;
        const { device: found, stop } = await devices().film(
          { session, device },
          { ...target, ended: () => target.ended("device") },
        );
        filmed = found;
        return { stop, poster: () => devices().poster(found.id) };
      },
      "The device sent no picture of its screen. A phone sends none while its screen is off.",
      signal,
    );
    return { device: filmed!, before };
  }

  /** The same for the browser page the agent can use, which `film` begins to film. */
  async startBrowser(
    session: string,
    film: (target: BrowserFilmTarget) => Promise<Filmed>,
    signal: AbortSignal,
  ): Promise<Recording | undefined> {
    const turn = this.#browserTurns.get(session) ?? { stoppedByPerson: false };
    if (turn.stoppedByPerson)
      throw new RecordingRefused(
        "The person stopped the film of the browser. Do not film it again in this turn, unless they ask for it in a new message.",
      );
    this.#browserTurns.set(session, turn);
    const stoppedByPerson = () => {
      turn.stoppedByPerson = true;
    };
    return this.#start(
      session,
      (target) => film({ ...target, stoppedByPerson }),
      "The browser sent no picture of its page. A page the person shared must stay visible to them during filming.",
      signal,
    );
  }

  async #start(
    session: string,
    film: (target: FilmTarget) => Promise<Filmed>,
    noPicture: string,
    signal: AbortSignal,
  ): Promise<Recording | undefined> {
    const earlier = this.#running.get(session);
    if (earlier && !earlier.finished)
      throw new RecordingRefused("A recording of yours runs already. End it with record_stop.");
    const running = this.#open(session);
    try {
      running.film = await film({
        size: (size) => {
          running.size = size;
          running.needsFull = true;
        },
        picture: (picture) => this.#take(running, picture),
        ended: (why) => this.#end(running, why),
      });
      if (running.state !== "open") running.film.stop();
      else if (running.startedAt === undefined) await this.#wait(running, firstPictureMs, signal);
      signal.throwIfAborted();
      if (running.startedAt === undefined) throw new RecordingRefused(noPicture);
      return await earlier?.finished?.catch(() => undefined);
    } catch (error) {
      this.#drop(running);
      if (this.#running.get(session) === running) {
        if (earlier) this.#running.set(session, earlier);
        else this.#running.delete(session);
      }
      throw error;
    }
  }

  /**
   * Notes a sentence that is spoken from now on, or once the one before it is over. Resolves a
   * moment after it began. Both times are in milliseconds, and `at` is from the start.
   */
  async say(
    session: string,
    text: string,
    signal: AbortSignal,
  ): Promise<{ at: number; takes: number }> {
    const { clock } = this.#options;
    const running = this.#ofSession(session);
    this.#refuseEnded(running);
    const { startedAt, sentences } = running;
    if (startedAt === undefined) throw new RecordingRefused("The recording has not begun yet.");
    if (sentences.length >= maxProofSentences)
      throw new RecordingRefused(
        `A recording has at most ${maxProofSentences} sentences. End it with record_stop.`,
      );
    const now = Math.round(clock.now() - startedAt);
    const sentence = { at: Math.max(now, this.#spokenUntil(running)), text };
    sentences.push(sentence);
    try {
      await this.#wait(running, sentence.at + beatMs - now, signal);
      signal.throwIfAborted();
    } catch (error) {
      if (clock.now() - startedAt < sentence.at) sentences.splice(sentences.indexOf(sentence), 1);
      throw error;
    }
    this.#refuseEnded(running);
    return { at: sentence.at, takes: spokenMs(text) };
  }

  /** Ends the recording of the session once its last sentence is over. */
  async stop(session: string, signal: AbortSignal): Promise<Recording> {
    const running = this.#ofSession(session);
    if (!running.finished) {
      if (running.startedAt === undefined)
        throw new RecordingRefused("The recording has not begun yet.");
      const now = this.#options.clock.now() - running.startedAt;
      await this.#wait(running, Math.max(beatMs, this.#spokenUntil(running) - now), signal);
      signal.throwIfAborted();
    }
    try {
      return await (running.finished ?? this.#finish(running));
    } finally {
      if (this.#running.get(session) === running) this.#running.delete(session);
    }
  }

  /** Nobody ends a recording after the turn, so it ends with it. */
  turnEnded(session: string): void {
    const running = this.#running.get(session);
    if (running) this.#end(running, "turn");
    this.#browserTurns.delete(session);
  }

  /** The files of a recording of that session, which stay where they are until `forget`. */
  take(session: string, id: string): TakenRecording | undefined {
    const scan = new StoredFileScan(this.#options, "recordings");
    const kept = scan.inspect(() => this.#read(session, id));
    if (!kept) return undefined;
    const { width, height, size, duration, sentences } = kept;
    const poster = this.#fileOf(kept, "poster");
    return {
      file: this.#fileOf(kept, "video"),
      poster: existsSync(poster) ? poster : undefined,
      width,
      height,
      size,
      duration,
      sentences,
    };
  }

  forget(session: string, id: string): void {
    if (!safeName.test(session) || !safeName.test(id)) return;
    for (const kind of ["about", "video", "poster"] as const)
      this.#remove(this.#fileOf({ session, id }, kind));
  }

  /** Removes the recordings of sessions that were deleted. */
  removeSessions(sessions: readonly string[]): void {
    for (const session of sessions) {
      const running = this.#running.get(session);
      if (running) this.#drop(running);
      this.#running.delete(session);
      this.#browserTurns.delete(session);
      this.#remove(this.#folderOf(session));
    }
  }

  #folderOf(session: string): string {
    if (!safeName.test(session))
      throw new Error("A session has an id that is no name for a folder");
    return join(this.#folder, session);
  }

  #fileOf({ id, session }: Pick<Kept, "id" | "session">, kind: keyof typeof endings): string {
    return join(this.#folderOf(session), id + endings[kind]);
  }

  #remove(path: string): void {
    removeStored(path, () => this.#options.log("Cannot remove the file of a recording."));
  }

  #open(session: string): Running {
    const { uid, clock } = this.#options;
    const id = randomUUID();
    preparePrivateFolder(this.#folder, uid, "recordings folder");
    preparePrivateFolder(this.#folderOf(session), uid, "recordings folder of a session");
    const fd = createPartial(this.#fileOf({ id, session }, "partial"));
    const running: Running = {
      id,
      session,
      fd,
      writer: new Mp4Writer({
        append: (bytes) => writeBytes(fd, bytes),
        writeAt: (offset, bytes) => writeSync(fd, bytes, 0, bytes.length, offset),
      }),
      times: new PictureTimes(clock),
      size: undefined,
      needsFull: true,
      startedAt: undefined,
      sentences: [],
      waiting: new Set(),
      timer: undefined,
      film: undefined,
      state: "open",
      finished: undefined,
    };
    this.#running.set(session, running);
    return running;
  }

  #ofSession(session: string): Running {
    const running = this.#running.get(session);
    if (!running) throw new RecordingRefused("No recording runs. Begin one with record_start.");
    return running;
  }

  #refuseEnded({ finished }: Running): void {
    if (finished)
      throw new RecordingRefused(
        "The recording ended by itself, so this sentence is not in it. record_stop gives it to you and says why.",
      );
  }

  /** When the last sentence is over, in milliseconds from the start. */
  #spokenUntil({ sentences }: Running): number {
    const last = sentences.at(-1);
    return last ? last.at + spokenMs(last.text) : 0;
  }

  /** Until the time is over, or the recording begins or ends. */
  #wait({ waiting }: Running, ms: number, signal: AbortSignal): Promise<void> {
    const { clock } = this.#options;
    return new Promise((resolve) => {
      const go = () => {
        clock.clearTimeout(timer);
        waiting.delete(go);
        signal.removeEventListener("abort", go);
        resolve();
      };
      const timer = clock.setTimeout(go, ms);
      waiting.add(go);
      signal.addEventListener("abort", go, { once: true });
      if (signal.aborted) go();
    });
  }

  #take(running: Running, picture: DevicePicture): void {
    const { writer, size, times } = running;
    if (running.state !== "open" || !size || picture.isImage) return;
    if (running.needsFull && !picture.isFull) return;
    if (writer.lengthWith(picture.bytes.length) > (this.#options.videoBytes ?? maxProofVideoBytes))
      return this.#end(running, "size");
    try {
      if (!writer.add(picture, times.next(picture.time), size)) return;
    } catch {
      return this.#lose(running);
    }
    running.needsFull = false;
    if (running.startedAt !== undefined) return;
    const { clock } = this.#options;
    running.startedAt = clock.now();
    running.timer = clock.setTimeout(() => this.#end(running, "time"), maxProofVideoMs);
    for (const go of running.waiting) go();
  }

  /** Ends it before the agent does. */
  #end(running: Running, why: RecordingEnd): void {
    if (running.state !== "open") return;
    if (running.startedAt === undefined) this.#drop(running);
    else this.#finish(running, why).catch(() => {});
  }

  /** Its file cannot be written. */
  #lose(running: Running): void {
    running.finished = Promise.reject(new RecordingRefused(notKept));
    running.finished.catch(() => {});
    this.#drop(running);
  }

  #finish(running: Running, why?: RecordingEnd): Promise<Recording> {
    const { clock } = this.#options;
    running.state = "closing";
    clock.clearTimeout(running.timer);
    const duration = Math.min(maxProofVideoMs, Math.round(clock.now() - running.startedAt!));
    running.finished = this.#write(running, Math.max(1, duration), why);
    for (const go of running.waiting) go();
    return running.finished;
  }

  async #write(
    running: Running,
    duration: number,
    end: RecordingEnd | undefined,
  ): Promise<Recording> {
    const { id, session, writer, fd } = running;
    const { clock, log } = this.#options;
    const poster = await this.#poster(running);
    if (running.state === "dropped") throw new RecordingRefused("The recording was removed.");
    running.film?.stop();
    try {
      const size = writer.end(duration);
      const sentences = running.sentences.filter(({ at }) => at < duration);
      const video: Video = { ...writer.size!, size, duration, sentences };
      const about = JSON.stringify({ ...video, endedAt: clock.now() });
      if (poster) this.#create(running, "poster", poster);
      closeSync(fd);
      running.state = "written";
      renameSync(this.#fileOf(running, "partial"), this.#fileOf(running, "video"));
      this.#create(running, "about", about);
      log(`Recorded ${id} in session ${session}, ${size} bytes, ${duration} ms`);
      this.#prune();
      return { id, ...video, end };
    } catch {
      this.#drop(running);
      this.#remove(this.#fileOf(running, "partial"));
      this.forget(session, id);
      throw new RecordingRefused(notKept);
    }
  }

  #create(running: Running, kind: "poster" | "about", bytes: string | Uint8Array): void {
    writeFileSync(this.#fileOf(running, kind), bytes, {
      mode: fileMode(this.#fileOf(running, kind)),
      flag: "wx",
    });
  }

  /** The film goes on meanwhile, as a device answers only while it is followed. */
  async #poster({ film }: Running): Promise<Buffer | undefined> {
    const { clock } = this.#options;
    let timer: unknown;
    const late = new Promise<undefined>((resolve) => {
      timer = clock.setTimeout(() => resolve(undefined), posterMs);
    });
    const taken = film?.poster().catch(() => undefined);
    const poster = await Promise.race([taken, late]);
    clock.clearTimeout(timer);
    return poster;
  }

  /** Leaves nothing of one that was not written yet. */
  #drop(running: Running): void {
    if (running.state === "written" || running.state === "dropped") return;
    running.state = "dropped";
    this.#options.clock.clearTimeout(running.timer);
    running.film?.stop();
    closeSync(running.fd);
    this.#remove(this.#fileOf(running, "partial"));
    this.#remove(this.#fileOf(running, "poster"));
    for (const go of running.waiting) go();
  }

  #read(session: string, id: string): Kept | undefined {
    if (!safeName.test(session) || !safeName.test(id)) return undefined;
    try {
      const about = aboutSchema.parse(
        JSON.parse(readFileSync(this.#fileOf({ session, id }, "about"), "utf8")),
      );
      statSync(this.#fileOf({ session, id }, "video"));
      return { ...about, id, session };
    } catch (error) {
      if (isSystemError(error) && error.code !== "ENOENT") throw error;
      return undefined;
    }
  }

  #prune(): void {
    const scan = new StoredFileScan(this.#options, "recordings");
    const { uid, clock, storedBytes = maxStoredBytes } = this.#options;
    if (!prepareIfPresent(this.#folder, uid, "recordings folder")) return;
    const files = scan
      .entries(this.#folder)
      .filter((name) => safeName.test(name))
      .flatMap((session) =>
        scan.entries(this.#folderOf(session)).map((name) => ({
          session,
          name,
          id: name.slice(0, name.length - extname(name).length),
        })),
      );
    const spared = new Set<string>();
    const newest: Kept[] = [];
    for (const { session, id, name } of files) {
      if (extname(name) !== endings.about) continue;
      const recording = scan.inspect(() => this.#read(session, id) ?? "invalid");
      if (recording === undefined) spared.add(id);
      else if (recording !== "invalid") newest.push(recording);
    }
    newest.sort((a, b) => b.endedAt - a.endedAt);
    const counts = new Map<string, number>();
    let bytes = 0;
    for (const { session, id, size, endedAt } of newest) {
      const count = (counts.get(session) ?? 0) + 1;
      counts.set(session, count);
      bytes += size;
      const fits = count <= maxPerSession && bytes <= storedBytes;
      if (clock.now() - endedAt < keepMs && (!scan.complete || fits)) spared.add(id);
    }
    for (const [session, { id, state }] of this.#running) {
      if (state === "open" || state === "closing") spared.add(id);
      else if (
        state === "written" &&
        !spared.has(id) &&
        (scan.complete || files.some((file) => file.id === id))
      )
        this.#running.delete(session);
    }
    for (const { session, name, id } of files)
      if (!spared.has(id)) this.#remove(join(this.#folderOf(session), name));
  }
}
