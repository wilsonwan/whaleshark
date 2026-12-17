import { randomUUID } from "node:crypto";
import {
  errorCode,
  maxHeardAs,
  wordListLimit,
  type ParsedParams,
  type WordListTerm,
} from "@whaleshark/protocol";
import { MethodError } from "../method-error.ts";
import type { Call, ServerParts } from "../methods.ts";
import type { Spelling } from "./correction.ts";
import { inTransaction } from "../session-store.ts";
import type { SessionClock } from "../timeline.ts";

type Project = string | null;
type Write = ParsedParams<"dictation.addTerm" | "dictation.updateTerm" | "dictation.addHeardAs">;

function nextTerm(terms: WordListTerm[], change: Write) {
  if ("id" in change) {
    const current = terms.find((entry) => entry.id === change.id)!;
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

export class WordLists {
  #parts: Pick<ServerParts, "db" | "log">;
  #clock: SessionClock;
  #readers = new Map<Project, Set<() => void>>();

  constructor(parts: Pick<ServerParts, "db" | "log">, clock: SessionClock) {
    this.#parts = parts;
    this.#clock = clock;
  }

  #terms(project: Project): WordListTerm[] {
    const { db } = this.#parts;
    if (
      project !== null &&
      !db.prepare("SELECT 1 FROM projects WHERE id = ? AND removed_at IS NULL").get(project)
    )
      throw new MethodError(errorCode.notFound, "The project does not exist");
    return db
      .prepare(
        "SELECT id, term, heard_as, updated FROM word_list_terms WHERE project_id IS ? ORDER BY updated DESC, rowid DESC",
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
    const names = new Set(local.map((entry) => entry.term.toLowerCase()));
    const reserved = new Set([
      ...names,
      ...local.flatMap((entry) => entry.heardAs.map((value) => value.toLowerCase())),
    ]);
    return [
      ...local,
      ...personal
        .filter((entry) => !names.has(entry.term.toLowerCase()))
        .map((entry) => ({
          ...entry,
          heardAs: entry.heardAs.filter((value) => !reserved.has(value.toLowerCase())),
        })),
    ];
  }

  #project(id: string): Project {
    const row = this.#parts.db
      .prepare("SELECT project_id FROM word_list_terms WHERE id = ?")
      .get(id);
    if (!row) throw new MethodError(errorCode.notFound, "The term does not exist");
    return row.project_id as Project;
  }

  #changed(project: Project, count: number) {
    this.#parts.log(`Dictation word list ${project ?? "personal"} now holds ${count} terms`);
    for (const notify of this.#readers.get(project) ?? []) notify();
  }

  remove(id: string) {
    const { db } = this.#parts;
    const { list, count } = inTransaction(db, () => {
      const list = this.#project(id);
      db.prepare("DELETE FROM word_list_terms WHERE id = ?").run(id);
      const count = db
        .prepare("SELECT count(*) AS n FROM word_list_terms WHERE project_id IS ?")
        .get(list)!.n as number;
      return { list, count };
    });
    this.#changed(list, count);
    return {};
  }

  write(change: Write): WordListTerm {
    const { db } = this.#parts;
    const { project, entry, count } = inTransaction(db, () => {
      const project = "id" in change ? this.#project(change.id) : change.project;
      const terms = this.#terms(project);
      const { current, term, heardAs } = nextTerm(terms, change);
      if (
        current &&
        current.term === term &&
        current.heardAs.length === heardAs.length &&
        current.heardAs.every((value, i) => heardAs[i] === value)
      )
        return { project, entry: current };
      const entry = { id: current?.id ?? randomUUID(), term, heardAs, updated: this.#clock.now() };
      checkSpellings(terms, entry);
      if (!current && terms.length >= wordListLimit)
        throw new MethodError(errorCode.wordListFull, "The list already holds 500 terms");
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
      return { project, entry, count: terms.length + (current ? 0 : 1) };
    });
    if (count !== undefined) this.#changed(project, count);
    return entry;
  }
}
