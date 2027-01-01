import { folderMode } from "./private-files.ts";
import { programs } from "./program.ts";
import { localFolder } from "./host-paths.ts";
import { randomUUID } from "node:crypto";
import {
  closeSync,
  createReadStream,
  existsSync,
  lstatSync,
  readdirSync,
  renameSync,
} from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
  entityIdSchema,
  maxSessionMoves,
  methods,
  moveBytesSchema,
  permissionModeSchema,
  sessionMoveItemSchema,
} from "@whaleshark/protocol";
import { preparePrivateFolder } from "./backup.ts";
import { freeSpace, fullBelow } from "./full-disk.ts";
import { fileIdentity } from "./git-move-files.ts";
import {
  chooseBranch,
  installCheckout,
  prepareCheckout,
  undoCheckout,
  type Checkout,
} from "./session-move-checkout.ts";
import { conversation, family, refused, stays } from "./session-move-conversation.ts";
import {
  haveCommits,
  locate,
  lookCode,
  packCode,
  requireCurrentHistory,
} from "./session-move-git.ts";
import { ImportConversation } from "./session-move-import.ts";
import type {
  IncomingMove,
  MoveLook,
  MovePacking,
  MovePackingOptions,
} from "./session-move-pack.ts";
import { check, digestBytes, limit, Reader, spool, Writer } from "./session-move-stream.ts";
import { moveFeatures, MoveProblem, moveFailure, packingFailure } from "./session-move-pack.ts";
import { WorktreeTurns } from "./worktree-turns.ts";
import { systemSessionClock } from "./timeline.ts";
import { inTransaction, SessionStore } from "./session-store.ts";

interface Journal {
  checkout?: Checkout;
  media: { path: string; identity: string }[];
}
interface Pending {
  dir: string;
  transfer: ImportConversation;
  journal: Journal;
  controller: AbortController;
  receiving: Promise<void>;
  finishing?: Promise<string>;
}

export class SessionMovePacking implements MovePacking {
  #options: MovePackingOptions;
  #base: string;
  #pending = new Map<string, Pending>();
  #turns = new WorktreeTurns(systemSessionClock);
  #sending = new Set<string>();

  constructor(options: MovePackingOptions) {
    this.#options = options;
    this.#base = join(options.dataDir, "session-moves");
    options.db.exec(`CREATE TABLE IF NOT EXISTS session_move_receipts (
    id TEXT PRIMARY KEY, session TEXT, pending TEXT
    ) STRICT`);
  }

  async recover() {
    check(this.#pending.size + this.#sending.size === 0);
    for (const row of this.#options.db
      .prepare("SELECT id,pending FROM session_move_receipts WHERE session IS NULL")
      .all()) {
      await this.#retryCleanup(() =>
        this.#undo(String(row.id), JSON.parse(String(row.pending)) as Journal),
      );
    }
    if (!existsSync(this.#base)) return;
    this.#prepare();
    for (const name of readdirSync(this.#base)) {
      if (/^[a-f0-9-]{36}$/.test(name))
        await this.#retryCleanup(() =>
          rm(join(this.#base, name), { recursive: true, force: true }),
        );
    }
  }

  async #retryCleanup(clean: () => Promise<void>) {
    try {
      await clean();
    } catch {
      this.#options.log(
        "Could not clean up an unfinished session move. Will try again at the next start.",
      );
    }
  }

  #prepare() {
    preparePrivateFolder(this.#base, process.getuid!(), "session moves");
  }

  #busy() {
    return this.#pending.size + this.#sending.size >= maxSessionMoves;
  }

  left(id: string) {
    const found = family(this.#options, id);
    if (found.state === "refused") throw new MoveProblem(found.message);
    const left = stays(this.#options, found.records);
    const labels = {
      terminals: "live terminals",
      previews: "previews",
      branches: "independent child branches",
      sideChats: "side chats",
      background: "background tasks",
      guestLinks: "guest links",
      automations: "automations",
    };
    const list = Object.entries(left).flatMap(([key, value]) =>
      value ? [labels[key as keyof typeof labels] + " (" + value + ")"] : [],
    );
    return list.length
      ? "Left on the original computer · " +
          list.join(", ") +
          ". Open the moved-from link to go back."
      : undefined;
  }

  async look(id: string, preview = false): Promise<MoveLook> {
    if (this.#sending.has(id)) return refused("changing");
    const found = family(this.#options, id, preview);
    if (found.state === "refused") return found;
    if (this.#busy()) return refused("busy");
    const { records, root } = found;
    const writer = new Writer();
    const contents = await conversation(this.#options, records, writer);
    writer.seal();
    const place = await locate(
      this.#options,
      root.worktree?.sessionFolder ?? this.#options.projectFolder(root.project),
    );
    const children = records
      .filter((r) => r.parent && (r.fast || r.ultracode))
      .map(({ id, agent, mode, model, thinkingLevel, fast, ultracode }) => ({
        id,
        agent,
        mode,
        model,
        thinkingLevel,
        fast,
        ultracode,
      }));
    const repository = place ? await lookCode(place, this.#options.dataDir, root.worktree) : null;
    return {
      state: "ready",
      bytes: writer.bytes,
      repository,
      contents,
      ...(root.fast && { fast: true }),
      ...(children.length && { children }),
      stays: stays(this.#options, records),
    };
  }

  async #destination(project: string, signal?: AbortSignal) {
    const folder = this.#options.projectFolder(project);
    try {
      return await locate(this.#options, folder, signal);
    } catch (error) {
      throw moveFailure(error, "repository");
    }
  }

  async have(project: string) {
    const place = await this.#destination(project);
    if (!place) return [];
    try {
      return await haveCommits(place);
    } catch (error) {
      throw moveFailure(error, "repository");
    }
  }

  async pack(
    id: string,
    code: boolean,
    have: readonly string[],
    signal?: AbortSignal,
    features = moveFeatures,
  ) {
    const found = family(this.#options, id);
    if (found.state === "refused") throw new MoveProblem(found.message);
    if (!features.familyDetails && found.records.some((record) => record.archivedAt !== null))
      throw new MoveProblem("Update the receiving computer to keep archived children archived.");
    if (code) {
      const separate = found.records.find(
        (record) =>
          record.worktree &&
          record.worktree.state !== "removed" &&
          record.worktree.id !== found.root.worktree?.id,
      );
      if (separate)
        throw new MoveProblem(
          `${separate.title || separate.id} has a separate worktree. Move without code.`,
        );
    }
    check(!this.#busy() && !this.#sending.has(id));
    this.#sending.add(id);
    const dir = join(this.#base, randomUUID());
    const path = join(dir, "stream");
    let closed = false;
    const close = async () => {
      if (closed) return;
      closed = true;
      this.#sending.delete(id);
      await rm(dir, { recursive: true, force: true });
    };
    try {
      this.#prepare();
      await mkdir(dir, { mode: folderMode(dir) });
      const writer = new Writer(path, signal);
      try {
        const { root, records } = found;
        await conversation(this.#options, records, writer, code, features);
        if (code || have.length) {
          const place = await locate(
            this.#options,
            root.worktree?.sessionFolder ?? this.#options.projectFolder(root.project),
            signal,
          );
          if (!place) throw new MoveProblem("This folder is not a Git repository.");
          if (code)
            await packCode(place, this.#options.dataDir, root.worktree, dir, have, writer, signal);
          else await requireCurrentHistory(place.git, have);
        }
        writer.seal();
      } finally {
        writer.close();
      }
      async function* stream() {
        try {
          yield* createReadStream(path, { signal });
        } finally {
          await close();
        }
      }
      return { bytes: writer.bytes, stream: stream(), close };
    } catch (error) {
      await close();
      throw packingFailure(error, code);
    }
  }

  async space(project: string, bytes: number, code: boolean) {
    limit(bytes);
    moveBytesSchema.parse(bytes);
    const place = await this.#destination(project);
    if (code && !place)
      throw new MoveProblem(
        "The folder there is not a Git repository. Choose another folder or leave the code behind.",
      );
    if (freeSpace(this.#options.dataDir) < fullBelow + bytes * (place ? 3 : 2)) return false;
    if (!place) return true;
    let work = localFolder(this.#options.worktreeFolder(), this.#options.system ?? programs);
    while (!existsSync(work) && dirname(work) !== work) work = dirname(work);
    return (
      freeSpace(work) >= bytes + fullBelow && freeSpace(place.source.common) >= bytes + fullBelow
    );
  }

  finished(id: string) {
    const session = this.#options.db
      .prepare("SELECT session FROM session_move_receipts WHERE id=?")
      .get(id)?.session;
    return typeof session === "string" ? session : undefined;
  }

  async receive(move: IncomingMove, stream: AsyncIterable<Uint8Array>, signal?: AbortSignal) {
    const id = entityIdSchema.parse(move.id);
    if (this.finished(id)) return;
    const old = this.#pending.get(id);
    if (old) return old.receiving;
    limit(move.bytes);
    check(move.bytes > digestBytes && !this.#busy());
    const offer = methods["sessions.expectMove"].params.parse({ ...move, wanted: move.chosen });
    const { name } = sessionMoveItemSchema.parse({
      ...move,
      kind: "session-move",
      direction: "from",
    });
    const checked = {
      ...offer,
      id,
      name,
      chosen: offer.wanted,
      refreshed: move.refreshed,
      ceiling: permissionModeSchema.parse(move.ceiling),
    };
    this.#prepare();
    const dir = join(this.#base, randomUUID());
    const pending: Pending = {
      dir,
      transfer: new ImportConversation(this.#options, checked, dir),
      journal: { media: [] },
      controller: new AbortController(),
      receiving: Promise.resolve(),
    };
    this.#pending.set(id, pending);
    const stop = signal
      ? AbortSignal.any([signal, pending.controller.signal])
      : pending.controller.signal;
    pending.receiving = this.#receive(checked, pending, stream, stop).catch(
      async (error: unknown) => {
        await this.#remove(id, pending);
        throw moveFailure(error, "unpack");
      },
    );
    return pending.receiving;
  }

  async #receive(
    move: IncomingMove,
    pending: Pending,
    stream: AsyncIterable<Uint8Array>,
    signal: AbortSignal,
  ) {
    if (!(await this.space(move.project, move.bytes, move.code)))
      throw new MoveProblem(
        "There is too little free space there. Free some space and try again.",
        "space",
      );
    const { dir, transfer, journal } = pending;
    await mkdir(dir, { mode: folderMode(dir) });
    const path = join(dir, "stream");
    await spool(path, move.bytes, stream, signal);
    const reader = new Reader(path);
    try {
      await transfer.stage(reader, signal);
      const place = await this.#destination(move.project, signal);
      if (place)
        journal.checkout = await prepareCheckout(this.#options, place, move, reader, dir, signal);
      else check(!move.code);
      check(reader.offset === reader.size);
      for (const path of transfer.files) {
        const identity = await fileIdentity(join(dir, "media", path));
        check(identity);
        journal.media.push({ path, identity });
      }
      signal.throwIfAborted();
    } finally {
      closeSync(reader.fd);
    }
  }

  async finish(id: string) {
    const done = this.finished(id);
    if (done) return done;
    const pending = this.#pending.get(id);
    check(pending);
    pending.finishing ??= this.#finish(id, pending);
    return pending.finishing;
  }

  async #finish(id: string, pending: Pending) {
    await pending.receiving;
    const { checkout } = pending.journal;
    try {
      const publish = () => this.#publish(id, pending);
      return checkout
        ? await this.#turns.take(
            checkout.plan.repository,
            systemSessionClock.now() + 300_000,
            () => moveFailure(undefined, "unpack"),
            publish,
            pending.controller.signal,
          )
        : await publish();
    } finally {
      await this.#remove(id, pending);
    }
  }

  async #publish(id: string, pending: Pending) {
    const { db, dataDir } = this.#options;
    const { journal, transfer, controller, dir } = pending;
    const { checkout } = journal;
    controller.signal.throwIfAborted();
    if (checkout) await chooseBranch(this.#options, checkout, controller.signal);
    try {
      db.prepare("INSERT INTO session_move_receipts(id,pending) VALUES(?,?)").run(
        id,
        JSON.stringify(journal),
      );
      if (checkout) await installCheckout(this.#options, checkout, controller.signal);
      const repositoryId = checkout ? await fileIdentity(checkout.plan.repository) : undefined;
      controller.signal.throwIfAborted();
      const store = new SessionStore(db);
      inTransaction(db, () => {
        transfer.commit();
        if (checkout) {
          store.insertWorktree(checkout.plan, repositoryId);
          store.attachWorktree(transfer.session, checkout.plan.id);
        }
        for (const { path } of journal.media) {
          const dest = join(dataDir, path);
          preparePrivateFolder(dirname(dest), process.getuid!(), "session files");
          check(!lstatSync(dest, { throwIfNoEntry: false }));
          renameSync(join(dir, "media", path), dest);
        }
        db.prepare("UPDATE session_move_receipts SET session=?,pending=NULL WHERE id=?").run(
          transfer.session,
          id,
        );
      });
      return transfer.session;
    } catch (error) {
      await this.#undo(id, journal);
      throw moveFailure(error, "unpack");
    }
  }

  async #undo(id: string, journal: Journal) {
    if (this.finished(id)) return;
    if (journal.checkout) await undoCheckout(this.#options, journal.checkout);
    for (const { path, identity } of journal.media) {
      const file = join(this.#options.dataDir, path);
      if ((await fileIdentity(file)) === identity) await rm(file, { recursive: true, force: true });
    }
    this.#options.db
      .prepare("DELETE FROM session_move_receipts WHERE id=? AND session IS NULL")
      .run(id);
  }

  async #remove(id: string, pending: Pending) {
    this.#pending.delete(id);
    await rm(pending.dir, { recursive: true, force: true });
  }

  async discard(id: string) {
    const pending = this.#pending.get(id);
    if (!pending) return;
    pending.controller.abort();
    if (pending.finishing) await pending.finishing.catch(() => undefined);
    else {
      await pending.receiving.catch(() => undefined);
      if (this.#pending.get(id) === pending) await this.#remove(id, pending);
    }
  }
}
