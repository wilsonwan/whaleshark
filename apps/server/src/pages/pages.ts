import { randomUUID } from "node:crypto";
import {
  errorCode,
  maxPagesPerSession,
  maxPageTitleLength,
  pageHtmlSchema,
  type Page,
  type ParsedParams,
  type Result,
} from "@whaleshark/protocol";
import type { Files } from "../files-methods.ts";
import { secretMark, type GivenSecrets } from "../given-secrets.ts";
import { MethodError } from "../method-error.ts";
import type { SessionStore } from "../session-store.ts";
import { pruneHourly } from "../stored-files.ts";
import { Timeline, type SessionClock } from "../timeline.ts";
import type { ToolOutcome } from "../tools/catalogue.ts";
import type { PageInput } from "../tools/show-page.ts";
import { PageFiles } from "./files.ts";

const maxStoredPageBytes = 512 * 1024 * 1024;

export interface PageStorage {
  dataDir: string;
  uid: number;
  readPage: Files["readPage"];
  storeBytes?: number;
}

interface PagesOptions extends PageStorage {
  store: SessionStore;
  timeline: (session: string) => Timeline;
  clock: SessionClock;
  log: (line: string) => void;
  fail: (error: unknown) => void;
}

interface StoredPage extends Page {
  session: string;
  file: string;
}

function stored(row: Record<string, unknown>): StoredPage {
  return {
    id: String(row.id),
    title: String(row.title),
    size: Number(row.size),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
    removed: Boolean(row.removed),
    session: String(row.session_id),
    file: String(row.file),
  };
}

function facts({ id, title, size, createdAt, updatedAt, removed }: Page): Page {
  return { id, title, size, createdAt, updatedAt, removed };
}

function pageTitle(title: string, secrets: GivenSecrets): string {
  let clean = secrets.scrub(title);
  while (clean !== title) {
    title = clean;
    clean = secrets.scrub(title);
  }
  const prefix = Array.from(clean).slice(0, maxPageTitleLength).join("");
  const mark = clean.lastIndexOf(secretMark, prefix.length - 1);
  return mark >= 0 && mark + secretMark.length > prefix.length ? prefix.slice(0, mark) : prefix;
}

function missing(): MethodError {
  return new MethodError(errorCode.notFound, "This session has no such page.");
}

export class Pages {
  #options: PagesOptions;
  #files: PageFiles;
  #stopPrune?: () => void;

  constructor(options: PagesOptions) {
    this.#options = options;
    this.#files = new PageFiles(options.dataDir, options.uid, options.log);
  }

  start(): void {
    this.#stopPrune = pruneHourly(this.#options, () => this.#prune());
  }

  stop(): void {
    this.#stopPrune?.();
  }

  list({ session }: ParsedParams<"pages.list">): Result<"pages.list"> {
    const { db } = this.#options.store;
    if (!db.prepare("SELECT 1 FROM sessions WHERE id = ?").get(session)) throw missing();
    const rows = db
      .prepare("SELECT * FROM pages WHERE session_id = ? ORDER BY created_at DESC, rowid DESC")
      .all(session);
    return { pages: rows.map((row) => facts(stored(row))) };
  }

  #get(session: string, id: string): StoredPage {
    const row = this.#options.store.db
      .prepare("SELECT * FROM pages WHERE id = ? AND session_id = ?")
      .get(id, session);
    if (!row) throw missing();
    return stored(row);
  }

  #present(session: string, page: string): StoredPage {
    const found = this.#get(session, page);
    if (found.removed)
      throw new MethodError(errorCode.pageRemoved, "This page was removed to make room.");
    return found;
  }

  find(session: string, page: string): Page {
    return facts(this.#present(session, page));
  }

  read({ session, page }: ParsedParams<"pages.read">): Result<"pages.read"> {
    const found = this.#present(session, page);
    return { page: facts(found), html: this.#files.read(found.file, found.size) };
  }

  async show(
    session: string,
    input: PageInput,
    secrets: GivenSecrets,
    signal: AbortSignal,
  ): Promise<ToolOutcome> {
    try {
      const html = input.html ?? (await this.#options.readPage(session, input.path!, signal));
      signal.throwIfAborted();
      const title = pageTitle(input.title, secrets);
      const checked = pageHtmlSchema.safeParse(secrets.scrub(html));
      if (!checked.success) return { error: `invalid_params: ${checked.error.issues[0]!.message}` };
      return this.#save(session, input.replace, title, Buffer.from(checked.data));
    } catch (error) {
      if (!(error instanceof MethodError)) throw error;
      switch (error.code) {
        case errorCode.invalidParams:
        case errorCode.storageFull:
        case errorCode.outsideFolder:
        case errorCode.notAFile:
          return { error: `${error.code}: ${error.message}` };
        default:
          return { error: "not_found: The page or its file could not be found." };
      }
    }
  }

  #save(session: string, replace: string | undefined, title: string, bytes: Buffer): ToolOutcome {
    const { store, clock } = this.#options;
    const record = store.session(session);
    if (!record || record.archivedAt !== null) throw missing();
    const old = replace === undefined ? undefined : this.#get(session, replace);
    if (!old) {
      const count = store.db
        .prepare("SELECT count(*) AS n FROM pages WHERE session_id = ?")
        .get(session);
      if (Number(count?.n) >= maxPagesPerSession) {
        return {
          error: "limit_reached: This session already shows 50 pages. Replace one instead.",
        };
      }
    }
    const size = bytes.length;
    const freed = this.#removalsFor(size - (old && !old.removed ? old.size : 0));
    if (!freed) return { error: "storage_full: Pages on this machine are using their 512 MiB." };
    const now = clock.now();
    const page: StoredPage = {
      id: old?.id ?? randomUUID(),
      session,
      title,
      size,
      file: this.#files.write(bytes),
      createdAt: old?.createdAt ?? now,
      updatedAt: now,
      removed: false,
    };
    try {
      this.#commit([...freed, page]);
    } catch (error) {
      this.#files.remove(page.file);
      throw error;
    }
    if (old && !old.removed) this.#files.remove(old.file);
    this.#log(old ? "Replaced" : "Showed", page);
    return { text: JSON.stringify({ page: page.id, title, size, replaced: old !== undefined }) };
  }

  #removalsFor(extra: number): StoredPage[] | undefined {
    const { store, storeBytes = maxStoredPageBytes } = this.#options;
    const total = store.db
      .prepare("SELECT coalesce(sum(size), 0) AS bytes FROM pages WHERE removed = 0")
      .get();
    let over = Number(total?.bytes) + extra - storeBytes;
    if (over <= 0) return [];
    const chosen: StoredPage[] = [];
    const oldest = store.db.prepare(`
      SELECT p.* FROM pages p JOIN sessions s ON s.id = p.session_id
      WHERE p.removed = 0 AND s.archived_at IS NOT NULL AND p.size > 0
      ORDER BY p.updated_at, p.rowid
    `);
    for (const row of oldest.iterate()) {
      const page = stored(row);
      chosen.push({ ...page, removed: true });
      over -= page.size;
      if (over <= 0) return chosen;
    }
    return undefined;
  }

  #commit(changes: StoredPage[]): void {
    const { store, timeline, clock } = this.#options;
    const timelines = new Map<string, Timeline>();
    for (const { session } of changes) {
      if (!timelines.has(session)) timelines.set(session, timeline(session));
    }
    const write = store.db.prepare(`
      INSERT INTO pages (id, session_id, title, size, file, created_at, updated_at, removed)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET title = excluded.title, size = excluded.size,
        file = excluded.file, updated_at = excluded.updated_at, removed = excluded.removed
    `);
    Timeline.commitAll([...timelines.values()], () => {
      for (const { id, session, title, size, file, createdAt, updatedAt, removed } of changes) {
        write.run(id, session, title, size, file, createdAt, updatedAt, Number(removed));
        const target = timelines.get(session)!;
        const item = store.item(session, id);
        const content = { kind: "page" as const, page: id, title, size, removed };
        if (item) target.rewrite({ ...item, time: createdAt }, content, clock.now());
        else target.addNow(id, content, createdAt);
      }
    });
    for (const page of changes) {
      if (!page.removed) continue;
      this.#files.remove(page.file);
      this.#log("Removed", page);
    }
  }

  /** Removes the files of pages whose rows were deleted. */
  removeFiles(files: readonly string[]): void {
    for (const file of files) this.#files.remove(file);
  }

  #log(action: string, { id, session, size }: StoredPage): void {
    this.#options.log(`${action} page ${id} in session ${session}, ${size} bytes`);
  }

  #prune(): void {
    const kept = this.#options.store.db.prepare("SELECT file FROM pages WHERE removed = 0").all();
    this.#files.prune(new Set(kept.map((row) => String(row.file))));
    const freed = this.#removalsFor(0);
    if (freed?.length) this.#commit(freed);
  }
}
