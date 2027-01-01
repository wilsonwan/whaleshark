import { createHash } from "node:crypto";
import { isAbsolute, join, relative } from "node:path";
import {
  maxGitBaseFiles,
  isGitPath,
  type GitTurnChanges,
  maxLostPaths,
  type LostFiles,
} from "@whaleshark/protocol";
import type { SessionClock } from "../timeline.ts";
import {
  PointsError,
  type FileChange,
  type FilePoints,
  type Folder,
  type TurnHistory,
} from "./file-points.ts";
import type { PointStore, TurnPoint, WentBack } from "./store.ts";

export const keepFilesMs = 30 * 24 * 60 * 60_000;
export const maxKeptTurns = 50;
const copyWaitMs = 5_000;
const restMs = 60 * 60_000;
const pruneMs = 24 * 60 * 60_000;

interface Running {
  turn?: RunningTurn;
  background: boolean;
  /** Sessions of one group are one agent and its subagents. */
  group: string;
  root?: string;
}

interface RunningTurn {
  number: number;
  /** Whether the agent used a tool before the files were kept. */
  late: boolean;
  /** Whether the session can go back at all. */
  kept: boolean;
}

export interface FolderFilesOptions {
  points: FilePoints;
  store: PointStore;
  clock: SessionClock;
  /** The working tree a session works in, null when in none, undefined when it is not known. */
  folder: (session: string) => Promise<Folder | null | undefined>;
  log: (line: string) => void;
}

export type Trees = Omit<NonNullable<WentBack["files"]>, "turn">;

/** Why the files of a turn cannot come back. */
type FilesStay = "no-repository" | "too-old" | "not-kept" | "other-folder" | "trust-changed";

/** The files a turn began with, or why they stay when that is known. */
interface Before {
  target?: { folder: Folder; tree: string };
  stay?: FilesStay;
}

/** What going back would do to the files, and which changes cannot be attributed to the agent. */
export interface Plan {
  folder: Folder;
  now: string;
  changes: FileChange[];
  lost?: LostFiles;
}

/** Keeps the files of a session's folder around each turn. */
export class FolderFiles {
  #options: FolderFilesOptions;
  #running = new Map<string, Running>();
  #work = new Map<string, Promise<void>>();
  /** The turns whose first files are being copied, as `turnKey` names them. */
  #pending = new Map<string, TurnHistory | undefined>();
  #copying = new Set<string>();
  /** The folders left alone for a while, because keeping their files failed. */
  #resting = new Map<string, number>();
  #timer: unknown;
  #closed = false;

  constructor(options: FolderFilesOptions) {
    this.#options = options;
  }

  start(): void {
    void this.#pruneAll().catch(() => {});
    this.#timer = this.#options.clock.setTimeout(() => this.start(), pruneMs);
  }

  async close(): Promise<void> {
    this.#closed = true;
    this.#options.clock.clearTimeout(this.#timer);
    await Promise.all(this.#work.values());
  }

  turnStarted(session: string, turn: number, group: string, kept: boolean): void {
    const previous = this.#running.get(session);
    this.#track(
      session,
      {
        group,
        background: previous?.background ?? false,
        root: previous?.root,
      },
      { number: turn, late: false, kept },
    );
  }

  backgroundChanged(session: string, group: string | undefined): void {
    const running = this.#running.get(session);
    if (running) {
      if (group !== undefined && !running.background && running.root === undefined)
        this.#track(session, running);
      running.background = group !== undefined;
      if (!running.background && running.turn === undefined) this.#running.delete(session);
    } else if (group !== undefined) {
      this.#track(session, { group, background: true });
    }
  }

  #track(session: string, running: Running, turn?: RunningTurn): void {
    if (turn) running.turn = turn;
    this.#running.set(session, running);
    const key = turn?.kept ? turnKey(session, turn.number) : undefined;
    if (key) {
      this.#copying.add(key);
      this.#pending.set(key, undefined);
    }
    this.#queue(session, async () => {
      try {
        const folder = await this.#folder(session, running);
        if (folder && turn?.kept)
          await this.#keep(session, turn.number, "before", folder, () => !turn.late);
      } finally {
        if (key) this.#copying.delete(key);
      }
    });
  }

  async #folder(session: string, running: Running) {
    const folder = await this.#options.folder(session);
    if (folder && this.#running.get(session) === running) {
      running.root = folder.root;
      this.#shareWith(session, running);
    }
    return folder;
  }

  toolStarted(session: string): void {
    const running = this.#running.get(session);
    if (running?.turn) running.turn.late = true;
  }

  turnEnded(session: string): void {
    const running = this.#running.get(session);
    if (running?.turn === undefined) return;
    const { turn } = running;
    running.turn = undefined;
    if (!running.background) this.#running.delete(session);
    if (!turn.kept && (!running.background || running.root !== undefined)) return;
    this.#queue(session, async () => {
      try {
        const folder = await this.#folder(session, running);
        if (folder && turn.kept)
          await this.#keep(session, turn.number, "after", folder, () => true);
      } finally {
        this.#pending.delete(turnKey(session, turn.number));
      }
    });
  }

  async comparison(
    session: string,
    requested?: number,
    list = true,
  ): Promise<{ result: GitTurnChanges; trees?: { root: string; from: string; to: string } }> {
    const { store } = this.#options;
    const turns = list ? store.reviewTurns(session) : [];
    const selected = requested ?? turns[0]?.turn;
    const point = selected === undefined ? undefined : store.activeTurn(session, selected);
    const result: GitTurnChanges = {
      turns,
      selected: point?.turn ?? null,
      state: "unavailable",
      files: [],
      more: false,
    };
    if (!point) return { result };
    if (this.#pending.has(turnKey(session, point.turn)))
      return { result: { ...result, state: "pending" } };
    if (!point.after || !point.before || point.turn < store.oldestKept(session, maxKeptTurns))
      return { result };
    const { target } = await this.before(session)(point);
    const saved = store.review(session, point.turn);
    if (!target || !saved || store.activeTurn(session, point.turn)?.after !== point.after)
      return { result };
    const { base, ...review } = saved;
    return {
      result: { ...result, ...review, state: "ready" },
      trees: { root: target.folder.root, from: base, to: point.after },
    };
  }

  /** Whether a session of another group works in the same folder now. */
  othersWork(session: string, group: string, root: string): boolean {
    return [...this.#running].some(
      ([id, other]) => id !== session && other.group !== group && other.root === root,
    );
  }

  /** Resolves once the files of every turn that ended are kept. */
  async settled(session: string): Promise<void> {
    while (this.#work.has(session)) await this.#work.get(session);
  }

  /** Resolves as `settled` does, but after 5 seconds at the latest. */
  async settledSoon(session: string): Promise<void> {
    if (!this.#work.has(session)) return;
    const { clock } = this.#options;
    let timer: unknown;
    const late = new Promise<void>((resolve) => {
      timer = clock.setTimeout(resolve, copyWaitMs);
    });
    await Promise.race([this.settled(session), late]);
    clock.clearTimeout(timer);
  }

  /**
   * Tells of each turn whether the files it began with can come back into the folder the session
   * has now. It looks for that folder once, and only when it is asked about a turn. To be called
   * at the moment the turns are read.
   */
  before(session: string): (turn: TurnPoint) => Promise<Before> {
    const { clock, store } = this.#options;
    const oldest = clock.now() - keepFilesMs;
    const oldestTurn = store.oldestKept(session, maxKeptTurns);
    const copying = new Set(this.#copying);
    let looked: Promise<Folder | null | undefined> | undefined;
    return async (turn) => {
      const { at, turn: number, folder: kept, before: tree } = turn;
      const folder = await (looked ??= this.#options.folder(session));
      if (folder === undefined || (!tree && copying.has(turnKey(session, number)))) return {};
      if (folder === null) return { stay: "no-repository" };
      if (at < oldest || (!tree && number < oldestTurn)) return { stay: "too-old" };
      if (!tree) return { stay: "not-kept" };
      if (!sameTree(kept, folder)) return { stay: "other-folder" };
      if (!sameFolder(kept, folder)) return { stay: "trust-changed" };
      return { target: { folder, tree } };
    };
  }

  async planBack(
    session: string,
    later: readonly TurnPoint[],
    target: { folder: Folder; tree: string },
    wentBack: WentBack | undefined,
  ): Promise<Plan> {
    const { folder, tree } = target;
    const { points, store } = this.#options;
    const now = await points.take(folder);
    const undo = this.undoFiles(session, wentBack);
    const restored = undo && sameFolder(undo.folder, folder) ? undo : undefined;
    const turns = [
      ...later,
      ...store.leftTurns(session).filter(({ turn }) => !restored || turn < restored.turn),
    ];
    const others = new Set<string>();
    let last: { tree: string; turn?: TurnPoint } | undefined;
    const step = async (next: string, turn?: TurnPoint) => {
      if (last) {
        const byAgent = turn !== undefined && last.turn === turn && !turn.shared;
        const edited = byAgent
          ? this.#attributedToAgent(
              session,
              folder,
              turn.turn,
              turns[turns.indexOf(turn) + 1]?.turn ?? restored?.turn,
            )
          : new Set<string>();
        await this.#collect(folder, last.tree, next, edited, others);
      }
    };
    for (const turn of turns) {
      if (turn.before) {
        await step(turn.before);
        last = { tree: turn.before, turn };
      }
      const running = this.#running.get(session)?.turn?.number === turn.turn;
      const after = turn.after ?? (running ? now : undefined);
      if (after) {
        await step(after, turn);
        last = { tree: after };
      }
    }
    if (restored) {
      await step(restored.now);
      last = { tree: restored.now };
    }
    await step(now);
    return this.#plan(folder, now, tree, others);
  }

  /** What bringing the files back that a go-back took would do. */
  async planUndo(session: string, files: NonNullable<WentBack["files"]>): Promise<Plan> {
    const folder = await this.#options.folder(session);
    if (!folder || !sameFolder(files.folder, folder))
      throw new PointsError("The session has another folder now.");
    const now = await this.#options.points.take(folder);
    const others = new Set<string>();
    await this.#collect(folder, files.now, now, new Set(), others);
    return this.#plan(folder, now, files.was, others, new Set(files.preserve));
  }

  async apply(
    session: string,
    { folder, now, changes }: Plan,
    commit: (files: Trees) => void,
  ): Promise<void> {
    const { points } = this.#options;
    const rollback = await points.restore(folder, now, changes);
    try {
      const after = await points.take(folder);
      const changed = new Set(changes.map(({ path }) => path));
      const preserve = (await points.changes(folder, now, after))
        .filter(({ path, to }) => to && !changed.has(path))
        .map(({ path }) => path);
      const files = { folder, was: now, now: after, ...(preserve.length && { preserve }) };
      await this.hold(session, files);
      commit(files);
    } catch (error) {
      await rollback?.();
      throw error;
    }
  }

  discarded(session: string): void {
    this.#queue(session, () => this.hold(session));
  }

  /** Keeps Git from cleaning the files of the session's turns, and these. */
  async hold(session: string, wentBack?: Trees): Promise<void> {
    const { points, store, clock } = this.#options;
    const previous = store.wentBack(session);
    const undo = this.undoFiles(session, previous);
    if (previous?.files && !undo) store.setWentBack(session, { ...previous, files: undefined });
    wentBack ??= undo;
    const held = store.prune(session, clock.now() - keepFilesMs, maxKeptTurns);
    const byFolder = new Map<string, { folder: Folder; trees: Map<string, string> }>();
    for (const folder of store.folders(session))
      byFolder.set(folder.gitDir, { folder, trees: new Map() });
    const bases = store.reviewBases(session);
    for (const { turn, folder, before, after } of held) {
      const trees = folder && byFolder.get(folder.gitDir)?.trees;
      if (before) trees?.set(`${turn}-before`, before);
      const base = bases.get(turn);
      if (base && base !== before) trees?.set(String(turn) + "-review", base);
      if (after) trees?.set(`${turn}-after`, after);
    }
    const kept = wentBack && byFolder.get(wentBack.folder.gitDir)?.trees;
    if (wentBack) kept?.set("was", wentBack.was).set("now", wentBack.now);
    for (const { folder, trees } of byFolder.values()) {
      try {
        await points.hold(folder, session, trees);
      } catch {
        continue;
      }
      if (!this.#closed && folder.gitDir !== wentBack?.folder.gitDir)
        store.released(session, folder);
    }
  }

  /** Lets go of everything that is kept for sessions, before their records are deleted. */
  async forget(sessions: readonly string[]): Promise<void> {
    for (const session of sessions) await this.releaseFiles(session)();
  }

  releaseFiles(session: string) {
    const { points, store } = this.#options;
    const folders = store.folders(session);
    return async () => {
      this.#running.delete(session);
      for (const folder of folders) await points.hold(folder, session, new Map()).catch(() => {});
    };
  }

  undoFiles(session: string, wentBack: WentBack | undefined) {
    const files = wentBack?.files;
    if (!files) return undefined;
    const { clock, store } = this.#options;
    const capturedAt = files.capturedAt ?? store.turnTime(session, files.turn);
    return capturedAt >= clock.now() - keepFilesMs ? { ...files, capturedAt } : undefined;
  }

  async #pruneAll() {
    const { store, clock } = this.#options;
    for (const session of store.holdingBefore(clock.now() - keepFilesMs)) {
      if (this.#closed) return;
      await this.hold(session);
    }
  }

  #queue(session: string, work: () => Promise<void>) {
    if (this.#closed) return;
    const done = (this.#work.get(session) ?? Promise.resolve())
      .then(work)
      .catch((error: unknown) => {
        this.#options.log(
          `Could not keep the files of session ${session}: ${error instanceof Error ? error.message : String(error)}`,
        );
      });
    this.#work.set(session, done);
    void done.then(() => {
      if (this.#work.get(session) === done) this.#work.delete(session);
    });
  }

  #shareWith(session: string, running: Running) {
    for (const [id, other] of this.#running) {
      if (id === session || other.group === running.group || other.root !== running.root) continue;
      if (other.turn?.kept) this.#options.store.share(id, other.turn.number);
      if (running.turn?.kept) this.#options.store.share(session, running.turn.number);
    }
  }

  async #keep(
    session: string,
    turn: number,
    side: "before" | "after",
    folder: Folder,
    inTime: () => boolean,
  ) {
    const { points, store, clock } = this.#options;
    if ((this.#resting.get(folder.gitDir) ?? 0) > clock.now()) return;
    const key = turnKey(session, turn);
    const history =
      side === "before"
        ? await points.history(folder).catch(() => undefined)
        : this.#pending.get(key);
    let tree: string;
    try {
      tree = await points.take(folder);
    } catch (error) {
      this.#resting.set(folder.gitDir, clock.now() + restMs);
      throw error;
    }
    if (this.#closed || !inTime()) return;
    const [point, next] = store.turns(session, turn - 1);
    if (point?.turn !== turn || (point.folder && !sameFolder(point.folder, folder))) return;
    store.setFiles(session, turn, side, tree, folder);
    try {
      if (side === "before") this.#pending.set(key, history);
      else if (point.before && history !== undefined) {
        const { base, changes, incomplete } = await points.review(
          folder,
          history,
          point.before,
          tree,
        );
        const paths = this.#attributedToAgent(session, folder, turn, next?.turn);
        const visible = changes.filter((change) => isGitPath(change.path));
        store.saveReview(session, turn, {
          base,
          more: visible.length > maxGitBaseFiles,
          ...(incomplete || visible.length !== changes.length ? { incomplete: true } : {}),
          files: visible.slice(0, maxGitBaseFiles).map(({ path, from, to }) => ({
            path,
            change: !from ? "added" : !to ? "deleted" : "modified",
            uncertain: point.shared || !paths.has(path),
          })),
        });
      }
    } finally {
      await this.hold(session);
    }
  }

  /** Adds the paths that differ between two trees, without those the agent changed. */
  async #collect(
    folder: Folder,
    from: string,
    to: string,
    edited: ReadonlySet<string>,
    others: Set<string>,
  ) {
    if (from === to) return;
    for (const { path } of await this.#options.points.changes(folder, from, to))
      if (!edited.has(path)) others.add(path);
  }

  #attributedToAgent(session: string, folder: Folder, turn: number, next?: number) {
    const paths = new Set<string>();
    const inside = (path: string) =>
      relative(folder.root, isAbsolute(path) ? path : join(folder.working, path));
    for (const item of this.#options.store.items(session, turn, next)) {
      if (item.kind !== "tool") continue;
      if (item.tool.kind === "command") return new Set<string>();
      if (item.status !== "done" || item.tool.kind !== "edit") continue;
      for (const { path, oldPath } of item.tool.changes) {
        paths.add(inside(path));
        if (oldPath !== undefined) paths.add(inside(oldPath));
      }
    }
    return paths;
  }

  async #plan(
    folder: Folder,
    now: string,
    target: string,
    others: ReadonlySet<string>,
    preserve?: ReadonlySet<string>,
  ) {
    const { points } = this.#options;
    const changes = (await points.allowed(folder, now, target)).filter(
      ({ path }) => !preserve?.has(path),
    );
    const lost = changes.map(({ path }) => path).filter((path) => others.has(path));
    return { folder, now, changes, ...(lost.length > 0 && { lost: lostFiles(lost, now) }) };
  }
}

function lostFiles(paths: readonly string[], now: string): LostFiles {
  const token = createHash("sha256")
    .update(now)
    .update(paths.join("\0"))
    .digest("hex")
    .slice(0, 32);
  return {
    paths: paths.slice(0, maxLostPaths),
    more: Math.max(0, paths.length - maxLostPaths),
    token,
  };
}

const turnKey = (session: string, turn: number) => `${session}:${turn}`;

const sameTree = (one: Folder | undefined, other: Folder) =>
  one?.gitDir === other.gitDir && one.root === other.root;

const sameFolder = (one: Folder | undefined, other: Folder) =>
  sameTree(one, other) && one?.trusted === other.trusted;
