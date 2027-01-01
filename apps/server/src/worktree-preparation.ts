import type { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import type { ParsedParams, WorktreeBase } from "@whaleshark/protocol";
import type { SessionClock } from "./timeline.ts";
import type { Worktrees } from "./worktrees.ts";
import { inDurableTransaction } from "./session-store.ts";

type Request = ParsedParams<"worktrees.prepare">;

export interface TemporaryTree {
  id: string;
  repository: string;
  folder: string;
  root: string;
  sessionPath: string;
  commit: string;
}

export interface PreparedTree extends TemporaryTree {
  elapsedMs: number;
}

interface Entry {
  id: string;
  owner: object;
  request: Request;
  expires: number;
  timer: unknown;
  ready: Promise<PreparedTree | undefined>;
  tree?: TemporaryTree;
  claimed?: boolean;
}

const lifetime = 5 * 60_000;

export class WorktreePreparations {
  #pending = new Map<string, Entry>();
  #seen = new WeakMap<object, Set<string>>();
  #tasks = new Set<Promise<void>>();
  #db: DatabaseSync;
  #clock: SessionClock;
  #trees: Worktrees;
  #log: (line: string) => void;
  #enabled: () => boolean;
  #stopping = false;

  constructor(
    db: DatabaseSync,
    clock: SessionClock,
    trees: Worktrees,
    log: (line: string) => void,
    enabled: () => boolean,
  ) {
    this.#db = db;
    this.#clock = clock;
    this.#trees = trees;
    this.#log = log;
    this.#enabled = enabled;
    db.exec(`CREATE TABLE IF NOT EXISTS worktree_preparations (
      id TEXT PRIMARY KEY, repository TEXT NOT NULL, folder TEXT NOT NULL,
      root TEXT NOT NULL, sessionPath TEXT NOT NULL, commitId TEXT NOT NULL
    )`);
  }

  async recover() {
    const rows = this.#db.prepare("SELECT * FROM worktree_preparations").all();
    for (const row of rows) {
      await this.#discard({
        id: String(row.id),
        repository: String(row.repository),
        folder: String(row.folder),
        root: String(row.root),
        sessionPath: String(row.sessionPath),
        commit: String(row.commitId),
      });
    }
  }

  prepare(owner: object, request: Request) {
    const { preparation } = request;
    const seen = this.#seen.get(owner) ?? new Set<string>();
    if (seen.has(preparation)) return this.#pending.get(preparation)?.owner === owner;
    if (
      this.#stopping ||
      !this.#enabled() ||
      this.#pending.size >= 4 ||
      this.#pending.has(preparation)
    )
      return false;
    seen.add(preparation);
    this.#seen.set(owner, seen);
    const id = randomUUID();
    const entry: Entry = {
      id,
      owner,
      request,
      expires: this.#clock.now() + lifetime,
      timer: this.#clock.setTimeout(() => this.release(owner, preparation), lifetime),
      ready: this.#trees
        .prepare(request, id, (tree) => {
          if (
            entry.tree ||
            this.#stopping ||
            !this.#enabled() ||
            (!entry.claimed && this.#pending.get(preparation) !== entry)
          )
            return false;
          inDurableTransaction(this.#db, () => {
            this.#db
              .prepare("INSERT INTO worktree_preparations VALUES (?, ?, ?, ?, ?, ?)")
              .run(tree.id, tree.repository, tree.folder, tree.root, tree.sessionPath, tree.commit);
          });
          entry.tree = tree;
          return true;
        })
        .catch(() => undefined),
    };
    this.#pending.set(preparation, entry);
    void entry.ready.then((tree) => {
      if (!tree && this.#pending.get(preparation) === entry) this.release(owner, preparation);
    });
    return true;
  }

  claim(owner: object, project: string, base: WorktreeBase, id: string) {
    const entry = this.#pending.get(id);
    if (!entry || entry.owner !== owner) return;
    if (
      !this.#enabled() ||
      entry.expires <= this.#clock.now() ||
      project !== entry.request.project ||
      JSON.stringify(base) !== JSON.stringify(entry.request.base)
    ) {
      this.release(owner, id);
      return;
    }
    this.#pending.delete(id);
    this.#clock.clearTimeout(entry.timer);
    entry.claimed = true;
    let used = false;
    return {
      id: entry.id,
      ready: entry.ready,
      used: () => {
        used = true;
        if (entry.tree) this.#forget(entry.tree);
      },
      finish: () => {
        if (!used) this.#clean(entry);
      },
    };
  }

  release(owner: object, id: string) {
    const entry = this.#pending.get(id);
    if (!entry || entry.owner !== owner) return;
    this.#pending.delete(id);
    this.#clock.clearTimeout(entry.timer);
    this.#clean(entry);
  }

  clear(owner?: object) {
    for (const [id, entry] of this.#pending)
      if (!owner || owner === entry.owner) this.release(entry.owner, id);
  }

  async stop() {
    this.#stopping = true;
    for (const entry of this.#pending.values()) this.#clock.clearTimeout(entry.timer);
    await Promise.all([
      ...this.#tasks,
      ...Array.from(this.#pending.values(), (entry) => entry.ready),
    ]);
  }

  #clean(entry: Entry) {
    const task = entry.ready.then(async () => {
      if (entry.tree) await this.#discard(entry.tree);
    });
    this.#tasks.add(task);
    void task.finally(() => this.#tasks.delete(task));
  }

  #forget(tree: TemporaryTree) {
    this.#db.prepare("DELETE FROM worktree_preparations WHERE id = ?").run(tree.id);
  }

  async #discard(tree: TemporaryTree) {
    try {
      await this.#trees.discard(tree);
      this.#forget(tree);
    } catch (error) {
      const reason =
        error instanceof RetainedPreparation
          ? error.message
          : "The registration or ownership could not be verified, or Git refused removal.";
      this.#log(`Kept prepared worktree ${tree.id}: ${reason}`);
    }
  }
}

export class RetainedPreparation extends Error {}

export type WorktreeClaim = NonNullable<ReturnType<WorktreePreparations["claim"]>>;
