import { posix } from "node:path";
import {
  errorCode,
  type FileChange,
  isGitPath,
  maxNewsFiles,
  type MissionNews,
  type NewsFile,
  type ThreadMention,
  type TimelineItem,
} from "@whaleshark/protocol";
import { osReason } from "../exit.ts";
import { pathInside } from "../files-locate.ts";
import type { Files } from "../files-methods.ts";
import { MethodError } from "../method-error.ts";
import type { SessionClock } from "../timeline.ts";
import { describeFile } from "./library.ts";

/** How long the news waits for its files. */
export const newsFilesMs = 5000;
const headBytes = 64 * 1024;
const maxNewsPathLength = 1000;
const readsAtATime = 4;

/** A session whose last turn has ended. */
export interface EndedSession {
  session: string;
  /** Its timeline without a running turn, the newest item first. */
  items: Iterable<TimelineItem>;
  /** The place in its timeline up to which its files were told. Undefined before the first time. */
  told: number | undefined;
}

export interface ToldSession {
  session: string;
  thread: string;
}

/** What the threads that ended made, read before it is decided which of them are told. */
export interface FoundFiles {
  /** Of the sessions that are told now. The order is that of `threads`. */
  of: (
    told: readonly ToldSession[],
    threads: readonly ThreadMention[],
  ) => Pick<MissionNews, "files" | "moreFiles">;
  /** Up to where the timeline of each of these sessions is told with this news. */
  places: (told: readonly ToldSession[]) => Record<string, number>;
}

interface Step {
  /** Never before the one of the step that came earlier in the same session. */
  time: number;
  changes: readonly FileChange[];
}

interface Work {
  folder: string;
  steps: Step[];
}

interface Touched {
  session: string;
  path: string;
  place: number;
  isNew: boolean;
  isThere: boolean;
}

type Facts = Pick<NewsFile, "size" | "mediaType">;

const inFolder = (folder: string, path: string) => JSON.stringify([folder, path]);

/** The edits since the files were told, the oldest first. */
function editsOf({ items, told }: EndedSession): { upTo: number | undefined; steps: Step[] } {
  const steps: Step[] = [];
  let upTo: number | undefined;
  for (const item of items) {
    if (told !== undefined && item.seq <= told) break;
    upTo ??= item.seq;
    if (item.kind !== "tool" || item.status !== "done") continue;
    if (item.tool.kind === "edit") steps.push({ time: item.time, changes: item.tool.changes });
  }
  steps.reverse();
  let latest = 0;
  for (const step of steps) latest = step.time = Math.max(latest, step.time);
  return { upTo, steps };
}

/** How each file was left, by its folder and path. */
function leftBy(works: readonly (Work & { session: string })[]): Map<string, Touched> {
  const files = new Map<string, Touched>();
  let place = 0;
  const steps = works
    .flatMap(({ session, folder, steps }) =>
      steps.map(({ time, changes }) => ({ session, folder, time, changes })),
    )
    .sort((a, b) => a.time - b.time);
  for (const { session, folder, changes } of steps)
    for (const { change, path: named, oldPath } of changes) {
      const path = pathInside(named, folder);
      const from = oldPath === undefined ? path : pathInside(oldPath, folder);
      const before = from === undefined ? undefined : files.get(inFolder(folder, from));
      if (from !== undefined && from !== path)
        files.set(inFolder(folder, from), {
          session,
          path: from,
          place: place++,
          isNew: before?.isNew ?? false,
          isThere: false,
        });
      if (path === undefined) continue;
      files.set(inFolder(folder, path), {
        session,
        path,
        place: before?.place ?? place++,
        isNew: before?.isNew ?? (change === "added" || from === undefined),
        isThere: change !== "deleted",
      });
    }
  return files;
}

interface Options {
  files: Pick<Files, "media">;
  folder: (session: string) => Promise<string>;
  clock: SessionClock;
  log: (line: string) => void;
}

/** Finds the files that stand under the message about threads that ended. */
export class NewsFiles {
  readonly #options: Options;

  constructor(options: Options) {
    this.#options = options;
  }

  /** Undefined when it failed or took too long. The news then goes out without files. */
  async find(
    ended: readonly EndedSession[],
    isShown: (path: string) => boolean,
  ): Promise<FoundFiles | undefined> {
    if (!ended.length) return undefined;
    const { clock, log } = this.#options;
    const reading = { isOver: false };
    let timer: unknown;
    const late = new Promise<undefined>((resolve) => {
      timer = clock.setTimeout(() => {
        log("The files for the news of a project took too long to read");
        resolve(undefined);
      }, newsFilesMs);
    });
    try {
      return await Promise.race([this.#read(ended, isShown, reading), late]);
    } catch (error) {
      const reason = error instanceof MethodError ? error.code : osReason(error);
      log(`Could not read the files for the news of a project: ${reason}`);
      return undefined;
    } finally {
      reading.isOver = true;
      clock.clearTimeout(timer);
    }
  }

  async #read(
    ended: readonly EndedSession[],
    isShown: (path: string) => boolean,
    reading: { isOver: boolean },
  ): Promise<FoundFiles> {
    const works = new Map<string, Work>();
    const upTo = new Map<string, number>();
    const wanted = new Map<string, { session: string; path: string }>();
    for (const one of ended) {
      const { session } = one;
      const edits = editsOf(one);
      if (edits.upTo === undefined) continue;
      if (edits.steps.length) {
        const folder = await this.#orUndefined(this.#options.folder(session));
        if (folder === undefined) continue;
        works.set(session, { folder, steps: edits.steps });
        for (const { changes } of edits.steps)
          for (const change of changes) {
            const path = pathInside(change.path, folder);
            if (path !== undefined && path.length <= maxNewsPathLength && isGitPath(path))
              if (isShown(path)) wanted.set(inFolder(folder, path), { session, path });
          }
      }
      upTo.set(session, edits.upTo);
    }
    const facts = new Map<string, Facts>();
    const left = wanted.entries();
    const readOn = async () => {
      for (const [key, { session, path }] of left) {
        if (reading.isOver) return;
        const found = await this.#orUndefined(this.#facts(session, path));
        if (found) facts.set(key, found);
      }
    };
    await Promise.all(Array.from({ length: readsAtATime }, readOn));
    return {
      of: (told, threads) => {
        const threadOf = new Map(told.map(({ session, thread }) => [session, thread]));
        const places = new Map(threads.map(({ id }, place) => [id, place]));
        const files = [
          ...leftBy(
            told.flatMap(({ session }) => {
              const work = works.get(session);
              return work ? [{ session, ...work }] : [];
            }),
          ),
        ]
          .flatMap(([key, { session, path, place, isNew, isThere }]) => {
            const known = facts.get(key);
            const thread = threadOf.get(session)!;
            const at = places.get(thread);
            if (!known || !isThere || at === undefined) return [];
            const change = isNew ? "added" : "modified";
            return [{ at, isNew, place, file: { thread, session, path, change, ...known } }];
          })
          .sort((a, b) => a.at - b.at || Number(b.isNew) - Number(a.isNew) || a.place - b.place)
          .map(({ file }) => file);
        const more = files.length - maxNewsFiles;
        return {
          ...(files.length && { files: files.slice(0, maxNewsFiles) }),
          ...(more > 0 && { moreFiles: more }),
        };
      },
      places: (told) =>
        Object.fromEntries(
          told.flatMap(({ session }) => {
            const place = upTo.get(session);
            return place === undefined ? [] : [[session, place]];
          }),
        ),
    };
  }

  async #facts(session: string, path: string): Promise<Facts> {
    const { size, data } = await this.#options.files.media(session, path, 0, headBytes);
    const { mediaType } = describeFile(posix.basename(path), Buffer.from(data, "base64"), size);
    return { size, mediaType };
  }

  /** Undefined for what is gone or may not be read. A server without time or places fails. */
  async #orUndefined<T>(work: Promise<T>): Promise<T | undefined> {
    try {
      return await work;
    } catch (error) {
      const isBusy =
        !(error instanceof MethodError) ||
        error.code === errorCode.filesBusy ||
        error.code === errorCode.timedOut;
      if (isBusy) throw error;
      return undefined;
    }
  }
}
