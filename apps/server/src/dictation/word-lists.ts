import { createHash, randomUUID } from "node:crypto";
import {
  errorCode,
  followedLists,
  maxHeardAs,
  sameWordListEntry,
  wordListLimit,
  wordListTermSchema,
  type SavedSetting,
  type ParsedParams,
  type WordListTerm,
} from "@whaleshark/protocol";
import { MethodError } from "../method-error.ts";
import type { Call, ServerParts } from "../methods.ts";
import type { Spelling } from "./correction.ts";
import type { SavedSettings } from "../saved-settings/index.ts";
import { inTransaction } from "../session-store.ts";
import type { SessionClock } from "../timeline.ts";

type Project = string | null;
type Write = ParsedParams<"dictation.addTerm" | "dictation.updateTerm" | "dictation.addHeardAs">;

function currentTerm(
  terms: WordListTerm[],
  { id, original }: ParsedParams<"dictation.removeTerm">,
) {
  const current = terms.find((entry) => entry.id === id)!;
  if (original && !sameWordListEntry(current, original))
    throw new MethodError(errorCode.conflict, "This word changed. Close it and open it again.");
  return current;
}

function nextTerm(terms: WordListTerm[], change: Write) {
  if ("id" in change) {
    const current = currentTerm(terms, change);
    return {
      current,
      term: change.term ?? current.term,
      heardAs: change.heardAs ?? current.heardAs,
    };
  }
  if (Array.isArray(change.heardAs))
    return { current: undefined, term: change.term, heardAs: change.heardAs };
  const key = change.term.toLowerCase();
  const current = terms.find((entry) => entry.term.toLowerCase() === key);
  const alias = change.heardAs.toLowerCase();
  const heardAs = current?.heardAs ?? [];
  return {
    current,
    term: current?.term ?? change.term,
    heardAs: heardAs.some((value) => value.toLowerCase() === alias)
      ? heardAs
      : [...heardAs, change.heardAs],
  };
}

function checkSpellings(terms: WordListTerm[], entry: WordListTerm) {
  const key = entry.term.toLowerCase();
  const aliases = new Set(entry.heardAs.map((value) => value.toLowerCase()));
  if (aliases.has(key))
    throw new MethodError(errorCode.invalidParams, "A heard spelling must differ from its term");
  if (entry.heardAs.length > maxHeardAs)
    throw new MethodError(errorCode.invalidParams, "A term can have at most eight heard spellings");
  for (const other of terms) {
    if (other.id === entry.id) continue;
    const otherKey = other.term.toLowerCase();
    if (otherKey === key)
      throw new MethodError(errorCode.termExists, "The list already holds this term");
    if (
      aliases.has(otherKey) ||
      other.heardAs.some((value) => value.toLowerCase() === key || aliases.has(value.toLowerCase()))
    )
      throw new MethodError(errorCode.heardAsTaken, "Another term uses this spelling");
  }
}

/** What the personal list keeps a term under: the same on every computer, and without its text. */
const partOf = (term: string) =>
  createHash("sha256").update(term.toLowerCase()).digest("hex").slice(0, 32);

/** Without the spellings that a newer term of the list has or uses, as two merged lists may hold. */
function withoutClashes(terms: WordListTerm[]): WordListTerm[] {
  const used = new Set(terms.map(({ term }) => term.toLowerCase()));
  return terms.map((entry) => ({
    ...entry,
    heardAs: entry.heardAs.filter((value) => {
      const key = value.toLowerCase();
      if (used.has(key)) return false;
      used.add(key);
      return true;
    }),
  }));
}

export class WordLists {
  #parts: Pick<ServerParts, "db" | "log">;
  #saved: SavedSettings;
  #clock: SessionClock;
  #readers = new Map<Project, Set<() => void>>();

  constructor(parts: Pick<ServerParts, "db" | "log">, saved: SavedSettings, clock: SessionClock) {
    this.#parts = parts;
    this.#saved = saved;
    this.#clock = clock;
    this.#personal();
    saved.onTaken(followedLists.words, () => this.#changed(null, this.#personal().length));
  }

  /** The terms for all projects, from every computer of the person, newest first. */
  #personal(): WordListTerm[] {
    const terms = [...this.#saved.parts(followedLists.words)].flatMap(([part, value]) => {
      const entry = wordListTermSchema.safeParse(value);
      return entry.success && partOf(entry.data.term) === part ? [entry.data] : [];
    });
    const ids = new Set<string>();
    const duplicates = new Set<string>();
    for (const { id } of terms) {
      if (ids.has(id)) duplicates.add(id);
      ids.add(id);
    }
    if (duplicates.size) {
      const repairs = new Map<string, WordListTerm>();
      for (const entry of terms) {
        if (!duplicates.has(entry.id)) continue;
        const part = partOf(entry.term);
        entry.id = part;
        repairs.set(part, entry);
      }
      if (!this.#parts.db.isTransaction) {
        const saved = inTransaction(this.#parts.db, () =>
          this.#saved.change(followedLists.words, repairs),
        );
        this.#saved.tell(saved);
      }
    }
    terms.sort((a, b) => b.updated - a.updated || (a.id < b.id ? -1 : 1));
    return withoutClashes(terms.slice(0, wordListLimit));
  }

  #terms(project: Project): WordListTerm[] {
    if (project === null) return this.#personal();
    const { db } = this.#parts;
    if (!db.prepare("SELECT 1 FROM projects WHERE id = ? AND removed_at IS NULL").get(project))
      throw new MethodError(errorCode.notFound, "The folder does not exist");
    return db
      .prepare(
        "SELECT id, term, heard_as, updated FROM word_list_terms WHERE project_id = ? ORDER BY updated DESC, rowid DESC",
      )
      .all(project)
      .map((row) => ({
        id: row.id as string,
        term: row.term as string,
        updated: row.updated as number,
        heardAs: JSON.parse(row.heard_as as string) as string[],
      }));
  }

  read(project: Project, call: Call) {
    const terms = this.#terms(project);
    const readers = this.#readers.get(project) ?? new Set<() => void>();
    const notify = () => call.sendEvent("dictation.wordListChanged", { project });
    readers.add(notify);
    this.#readers.set(project, readers);
    call.subscribe(project === null ? "words" : "words:" + project, () => {
      readers.delete(notify);
      if (readers.size === 0) this.#readers.delete(project);
    });
    return { project, terms, limit: wordListLimit } as const;
  }

  merged(project?: string) {
    if (project === undefined) return this.#terms(null);
    return this.withPersonal(this.#terms(project));
  }

  /** A project's terms first, then the personal ones that they do not name or hear. */
  withPersonal<T extends Spelling>(local: readonly T[]): (T | WordListTerm)[] {
    const personal = this.#terms(null);
    const reserved = new Set([
      ...local.map((entry) => entry.term.toLowerCase()),
      ...local.flatMap((entry) => entry.heardAs.map((value) => value.toLowerCase())),
    ]);
    return [
      ...local,
      ...personal
        .filter((entry) => !reserved.has(entry.term.toLowerCase()))
        .map((entry) => ({
          ...entry,
          personal: true,
          heardAs: entry.heardAs.filter((value) => !reserved.has(value.toLowerCase())),
        })),
    ];
  }

  #project(id: string): Project {
    const row = this.#parts.db
      .prepare("SELECT project_id FROM word_list_terms WHERE id = ?")
      .get(id);
    if (!row && this.#personal().some((term) => term.id === id)) return null;
    if (!row) throw new MethodError(errorCode.notFound, "The term does not exist");
    return row.project_id as string;
  }

  #changed(project: Project, count: number) {
    this.#parts.log(`Dictation word list ${project ?? "personal"} now holds ${count} terms`);
    for (const notify of this.#readers.get(project) ?? []) notify();
  }

  remove(id: string, original?: Spelling) {
    const { db } = this.#parts;
    let saved: SavedSetting[] = [];
    const { list, count } = inTransaction(db, () => {
      const list = this.#project(id);
      const terms = this.#terms(list);
      const { term } = currentTerm(terms, { id, original });
      if (list === null) {
        saved = this.#saved.change(followedLists.words, new Map([[partOf(term), null]]));
      } else db.prepare("DELETE FROM word_list_terms WHERE id = ?").run(id);
      return { list, count: terms.length - 1 };
    });
    this.#saved.tell(saved);
    this.#changed(list, count);
    return {};
  }

  write(change: Write): WordListTerm {
    const { db } = this.#parts;
    let saved: SavedSetting[] = [];
    const { project, entry, count } = inTransaction(db, () => {
      const project = "id" in change ? this.#project(change.id) : change.project;
      const terms = this.#terms(project);
      const { current, term, heardAs } = nextTerm(terms, change);
      if (current && sameWordListEntry(current, { term, heardAs }))
        return { project, entry: current };
      const newest = project === null && terms[0] ? terms[0].updated + 1 : 0;
      const updated = Math.max(this.#clock.now(), newest);
      const entry = { id: current?.id ?? randomUUID(), term, heardAs, updated };
      checkSpellings(terms, entry);
      if (!current && terms.length >= wordListLimit)
        throw new MethodError(errorCode.wordListFull, "The list already holds 500 terms");
      const count = terms.length + (current ? 0 : 1);
      if (project === null) {
        const parts = new Map<string, unknown>();
        if (current && partOf(current.term) !== partOf(term)) {
          entry.id = randomUUID();
          parts.set(partOf(current.term), null);
        }
        saved = this.#saved.change(followedLists.words, parts.set(partOf(term), entry));
        return { project, entry, count };
      }
      db.prepare(`INSERT INTO word_list_terms (id, project_id, term, term_key, heard_as, updated)
        VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET
        term=excluded.term, term_key=excluded.term_key, heard_as=excluded.heard_as, updated=excluded.updated`).run(
        entry.id,
        project,
        term,
        term.toLowerCase(),
        JSON.stringify(heardAs),
        entry.updated,
      );
      return { project, entry, count };
    });
    this.#saved.tell(saved);
    if (count !== undefined) this.#changed(project, count);
    return entry;
  }
}
