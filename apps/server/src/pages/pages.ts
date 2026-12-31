import { randomUUID } from "node:crypto";
import type { SQLInputValue } from "node:sqlite";
import {
  errorCode,
  maxPagesPerSession,
  maxPageTitleLength,
  maxPageVersions,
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
const fullText = "Pages on this machine are using their 512 MiB.";

export interface PageStorage {
  dataDir: string;
  uid: number | undefined;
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
  version: number;
  versions: number;
  session: string;
  file: string;
}

/** A version that is not the newest of its page. */
interface EarlierVersion {
  page: string;
  session: string;
  version: number;
  title: string;
  size: number;
  file: string;
  createdAt: number;
}

/** What goes to make room: whole pages, and versions of pages that stay. */
interface Removals {
  pages: StoredPage[];
  versions: EarlierVersion[];
}

interface NewVersion {
  title: string;
  bytes: Buffer;
  /** The version that the person went back to, whose content this is. */
  restored?: number;
}

/** The person went back to an earlier version of a page. */
export interface GoBack {
  page: string;
  title: string;
  /** The version the person chose. */
  from: number;
  /** The version it became. */
  as: number;
  newest: number;
}

/** What tells an agent of the go-backs, in front of the person's next message. */
export function goBackNote(goBacks: readonly GoBack[]): string {
  const lines = goBacks.map(({ page, title, from, as, newest }) => {
    const state =
      newest === as
        ? `It is the newest again, as version ${as}.`
        : `It became version ${as}, and you did not know that when you made version ${newest}, the newest now.`;
    return `The person went back to version ${from} of the visual ${JSON.stringify(title)} (page ${page}). ${state}`;
  });
  return `[From Whaleshark, not written by the person: ${lines.join(" ")} Continue from what the person chose, not from what you made after it. If you no longer have its HTML, read_page gives it.]`;
}

const pageRows = `SELECT p.*, 1 + (SELECT count(*) FROM page_versions v WHERE v.page_id = p.id)
  AS versions FROM pages p`;
const versionRows = `SELECT v.*, p.session_id FROM page_versions v
  JOIN pages p ON p.id = v.page_id JOIN sessions s ON s.id = p.session_id`;

function stored(row: Record<string, unknown>): StoredPage {
  return {
    id: String(row.id),
    title: String(row.title),
    size: Number(row.size),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
    removed: Boolean(row.removed),
    version: Number(row.version),
    versions: Number(row.versions),
    session: String(row.session_id),
    file: String(row.file),
  };
}

function earlier(row: Record<string, unknown>): EarlierVersion {
  return {
    page: String(row.page_id),
    session: String(row.session_id),
    version: Number(row.version),
    title: String(row.title),
    size: Number(row.size),
    file: String(row.file),
    createdAt: Number(row.created_at),
  };
}

function facts({ session: _session, file: _file, ...page }: StoredPage): Page {
  return page;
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
      .prepare(`${pageRows} WHERE p.session_id = ? ORDER BY p.created_at DESC, p.rowid DESC`)
      .all(session);
    return { pages: rows.map((row) => facts(stored(row))) };
  }

  #get(session: string, id: string): StoredPage {
    const row = this.#options.store.db
      .prepare(`${pageRows} WHERE p.id = ? AND p.session_id = ?`)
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
    return facts(this.#shown(session, page));
  }

  /** A page that the session's conversation can show: its own, or one of a session it is a copy of. */
  #shown(session: string, page: string): StoredPage {
    const row = this.#options.store.db
      .prepare(`WITH RECURSIVE from_sessions (id) AS (
          SELECT ? UNION SELECT s.copied_from FROM sessions s JOIN from_sessions f ON f.id = s.id
            WHERE s.copied_from IS NOT NULL)
        SELECT session_id FROM pages WHERE id = ? AND session_id IN from_sessions`)
      .get(session, page);
    return this.#present(row ? String(row.session_id) : session, page);
  }

  read({ session, page, version }: ParsedParams<"pages.read">): Result<"pages.read"> {
    const found = this.#version(this.#shown(session, page), version);
    return { page: facts(found), html: this.#files.read(found.file, found.size) };
  }

  /** The page as it was in a version it still has. */
  #version(page: StoredPage, version = page.version): StoredPage {
    if (version === page.version) return page;
    const row = this.#options.store.db
      .prepare(`${versionRows} WHERE v.page_id = ? AND v.version = ?`)
      .get(page.id, version);
    if (!row) throw new MethodError(errorCode.notFound, "This version is not kept any more.");
    const { title, size, file, createdAt } = earlier(row);
    return { ...page, version, title, size, file, updatedAt: createdAt };
  }

  /** Makes a copy of an earlier version the newest one. Does nothing for the newest itself. */
  restore({ session, page, version }: ParsedParams<"pages.restore">): Result<"pages.restore"> {
    const newest = this.#present(session, page);
    if (this.#options.store.session(session)?.archivedAt !== null)
      throw new MethodError(errorCode.sessionArchived, "The session is archived.");
    if (version === newest.version) return { page: facts(newest) };
    const { title, file, size } = this.#version(newest, version);
    const bytes = Buffer.from(this.#files.read(file, size));
    const restored = this.#store(session, newest, { title, bytes, restored: version });
    if (!restored) throw new MethodError(errorCode.storageFull, fullText);
    this.#log("Went back to an earlier version of", restored);
    return { page: facts(restored) };
  }

  /** The go-backs of a session that its agent does not know of yet, at most one for each page. */
  untold(session: string): GoBack[] {
    return this.#options.store.db
      .prepare(
        `SELECT id, title, version, restored_from, restored_as FROM pages
        WHERE session_id = ? AND restored_as IS NOT NULL AND removed = 0 ORDER BY updated_at`,
      )
      .all(session)
      .map((row) => ({
        page: String(row.id),
        title: String(row.title),
        from: Number(row.restored_from),
        as: Number(row.restored_as),
        newest: Number(row.version),
      }));
  }

  told(goBacks: readonly GoBack[] = []): void {
    const clear = this.#options.store.db.prepare(
      `UPDATE pages SET restored_from = NULL, restored_as = NULL WHERE id = ? AND restored_as = ?`,
    );
    for (const { page, as } of goBacks) clear.run(page, as);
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
    const { store } = this.#options;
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
    const page = this.#store(session, old, { title, bytes });
    if (!page) return { error: `storage_full: ${fullText}` };
    this.#log(old ? "Replaced" : "Showed", page);
    const { id, size, version } = page;
    return {
      text: JSON.stringify({ page: id, title, size, replaced: old !== undefined, version }),
    };
  }

  /** Stores the newest version of a page, new or `old`. Gives nothing when there is no room. */
  #store(
    session: string,
    old: StoredPage | undefined,
    { title, bytes, restored }: NewVersion,
  ): StoredPage | undefined {
    const { clock } = this.#options;
    const kept = old && !old.removed ? old : undefined;
    const size = bytes.length;
    const removals = this.#removalsFor(size, kept);
    if (!removals) return undefined;
    const now = Math.max(clock.now(), old?.updatedAt ?? 0);
    const page: StoredPage = {
      id: old?.id ?? randomUUID(),
      session,
      title,
      size,
      file: this.#files.write(bytes),
      createdAt: old?.createdAt ?? now,
      updatedAt: now,
      removed: false,
      version: (old?.version ?? 0) + 1,
      versions: 1,
    };
    try {
      this.#commit(removals, { page, old: kept, restored });
    } catch (error) {
      this.#files.remove(page.file);
      throw error;
    }
    return this.#get(session, page.id);
  }

  /**
   * What has to go before a page of this size fits, with its earlier versions as far as they may
   * stay. The oldest goes first: what archived sessions hold, then earlier versions elsewhere, and
   * last the version that the new one replaces.
   */
  #removalsFor(extra: number, replaced?: StoredPage): Removals | undefined {
    const { store, storeBytes = maxStoredPageBytes } = this.#options;
    const { db } = store;
    const removals: Removals = { pages: [], versions: [] };
    if (replaced) {
      const surplus = replaced.versions + 1 - maxPageVersions;
      removals.versions = db
        .prepare(`${versionRows} WHERE v.page_id = ? ORDER BY v.version LIMIT ?`)
        .all(replaced.id, Math.max(0, surplus))
        .map(earlier);
    }
    const total = db
      .prepare(
        `SELECT (SELECT coalesce(sum(size), 0) FROM pages WHERE removed = 0)
        + (SELECT coalesce(sum(size), 0) FROM page_versions) AS bytes`,
      )
      .get();
    let over = Number(total?.bytes) + extra - storeBytes;
    for (const { size } of removals.versions) over -= size;
    if (over <= 0) return removals;
    const surplus = new Set(removals.versions.map(({ file }) => file));
    const oldest = db.prepare(`
      SELECT s.archived_at IS NULL AS active, 0 AS newest, v.page_id AS page, v.version, v.file,
        v.size, v.created_at AS made
      FROM page_versions v JOIN pages p ON p.id = v.page_id JOIN sessions s ON s.id = p.session_id
      UNION ALL
      SELECT 0, 1, p.id, p.version, p.file, p.size, p.updated_at
      FROM pages p JOIN sessions s ON s.id = p.session_id
      WHERE p.removed = 0 AND s.archived_at IS NOT NULL AND p.size > 0
      ORDER BY active, made, page, version
    `);
    for (const { newest, page, version, file, size } of oldest.iterate()) {
      if (surplus.has(String(file))) continue;
      if (newest) removals.pages.push(stored(this.#row(pageRows, "p.id = ?", page!)));
      else
        removals.versions.push(
          earlier(this.#row(versionRows, "v.page_id = ? AND v.version = ?", page!, version!)),
        );
      over -= Number(size);
      if (over <= 0) return removals;
    }
    if (!replaced || over > replaced.size) return undefined;
    const { id, session, version, title, size, file, updatedAt } = replaced;
    removals.versions.push({ page: id, session, version, title, size, file, createdAt: updatedAt });
    return removals;
  }

  #row(rows: string, where: string, ...values: SQLInputValue[]) {
    return this.#options.store.db.prepare(`${rows} WHERE ${where}`).get(...values)!;
  }

  #commit(
    { pages, versions }: Removals,
    added?: { page: StoredPage; old?: StoredPage; restored?: number },
  ): void {
    const { store, timeline, clock } = this.#options;
    const { db } = store;
    const changed = new Map<string, string>();
    for (const { page, session } of versions) changed.set(page, session);
    for (const { id, session } of pages) changed.set(id, session);
    if (added) changed.set(added.page.id, added.page.session);
    const timelines = new Map<string, Timeline>();
    for (const session of changed.values())
      if (!timelines.has(session)) timelines.set(session, timeline(session));
    Timeline.commitAll([...timelines.values()], () => {
      if (added) this.#write(added.page, added.old, added.restored);
      const drop = db.prepare("DELETE FROM page_versions WHERE page_id = ? AND version = ?");
      for (const { page, version } of versions) drop.run(page, version);
      const remove = db.prepare("UPDATE pages SET removed = 1 WHERE id = ?");
      for (const { id } of pages) remove.run(id);
      for (const [id, session] of changed) {
        const page = this.#get(session, id);
        const { title, size, removed, version, versions, createdAt } = page;
        const content = {
          kind: "page" as const,
          page: id,
          title,
          size,
          removed,
          version,
          versions,
        };
        const target = timelines.get(session)!;
        const item = store.item(session, id);
        if (item) target.rewrite({ ...item, time: createdAt }, content, clock.now());
        else target.addNow(id, content, createdAt);
      }
    });
    for (const { file } of [...versions, ...pages]) this.#files.remove(file);
    for (const page of pages) this.#log("Removed", page);
    for (const { page, session, version, size } of versions)
      this.#options.log(
        `Removed version ${version} of page ${page} in session ${session}, ${size} bytes`,
      );
  }

  #write(page: StoredPage, old: StoredPage | undefined, restored: number | undefined): void {
    const { db } = this.#options.store;
    if (old)
      db.prepare(
        `INSERT INTO page_versions (page_id, version, title, size, file, created_at)
        VALUES (?, ?, ?, ?, ?, ?)`,
      ).run(old.id, old.version, old.title, old.size, old.file, old.updatedAt);
    const { id, session, title, size, file, createdAt, updatedAt, version } = page;
    db.prepare(
      `INSERT INTO pages (id, session_id, title, size, file, created_at, updated_at, removed, version)
      VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?)
      ON CONFLICT(id) DO UPDATE SET title = excluded.title, size = excluded.size,
        file = excluded.file, updated_at = excluded.updated_at, removed = 0,
        version = excluded.version`,
    ).run(id, session, title, size, file, createdAt, updatedAt, version);
    if (restored !== undefined)
      db.prepare("UPDATE pages SET restored_from = ?, restored_as = ? WHERE id = ?").run(
        restored,
        version,
        id,
      );
  }

  /** Removes the files of pages whose rows were deleted. */
  removeFiles(files: readonly string[]): void {
    for (const file of files) this.#files.remove(file);
  }

  #log(action: string, { id, session, size }: StoredPage): void {
    this.#options.log(`${action} page ${id} in session ${session}, ${size} bytes`);
  }

  #prune(): void {
    const kept = this.#options.store.db
      .prepare("SELECT file FROM pages WHERE removed = 0 UNION ALL SELECT file FROM page_versions")
      .all();
    this.#files.prune(new Set(kept.map((row) => String(row.file))));
    const freed = this.#removalsFor(0);
    if (freed?.pages.length || freed?.versions.length) this.#commit(freed);
  }
}
