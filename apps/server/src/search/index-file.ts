import { closeSync, openSync, rmSync } from "node:fs";
import { DatabaseSync, type StatementSync } from "node:sqlite";
import { busyTimeoutMs, databaseFiles, readNumber } from "../database.ts";
import { inTransaction } from "../session-store.ts";
import { indexKey, matchOf, wordsOf, type Phrase } from "./words.ts";

export const searchFileName = "search.db";

const layout = 2;
/** Leaves room for this many texts with the same time, and keeps places within 2^53. */
const placesPerMillisecond = 1024;
const maxTime = 8e12;
const mergedPages = 200;
/** SQLite's documentation: a merge that changes fewer rows than this found nothing to merge. */
const mergeChanges = 2;
const maxIndexedLength = 256 * 1024;

export interface IndexedText {
  seq: number;
  time: number;
  /** Null when the item has no words of a person or an agent to find. */
  text: string | null;
}

export interface TextPlace {
  session: string;
  seq: number;
}

/**
 * The words of every conversation, in a database file of their own beside the server's. It can be
 * made anew from the server's database at any time, and a server that does not know it leaves it
 * alone.
 */
export class SearchIndex {
  #db: DatabaseSync;
  #numberOf: StatementSync;
  #placeOf: StatementSync;
  #taken: StatementSync;
  #addPlace: StatementSync;
  #addWords: StatementSync;
  #removePlace: StatementSync;
  #removeWords: StatementSync;
  #find: StatementSync;

  /** A file with another layout, or that is damaged, is made anew. */
  static open(path: string): SearchIndex {
    try {
      return new SearchIndex(path);
    } catch {
      removeIndex(path);
      return new SearchIndex(path);
    }
  }

  private constructor(path: string) {
    closeSync(openSync(path, "a", 0o600));
    this.#db = new DatabaseSync(path, { timeout: busyTimeoutMs, allowExtension: false });
    try {
      this.#prepareLayout();
    } catch (error) {
      this.#db.close();
      throw error;
    }
    const db = this.#db;
    this.#numberOf = db.prepare("SELECT number, seq, cut_at FROM sessions WHERE id = ?");
    this.#placeOf = db.prepare("SELECT place FROM texts WHERE session = ? AND seq = ?");
    this.#taken = db.prepare(
      "SELECT max(place) AS place FROM texts WHERE place >= ? AND place < ?",
    );
    this.#addPlace = db.prepare("INSERT INTO texts (place, session, seq) VALUES (?, ?, ?)");
    this.#addWords = db.prepare("INSERT INTO words (rowid, text) VALUES (?, ?)");
    this.#removePlace = db.prepare("DELETE FROM texts WHERE place = ?");
    this.#removeWords = db.prepare("DELETE FROM words WHERE rowid = ?");
    this.#find = db.prepare(`SELECT s.id AS session, t.seq AS seq
      FROM words w CROSS JOIN texts t ON t.place = w.rowid CROSS JOIN sessions s ON s.number = t.session
      WHERE words MATCH ? ORDER BY w.rowid DESC`);
  }

  #prepareLayout() {
    const db = this.#db;
    db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON");
    const found = readNumber(db, "PRAGMA user_version", "user_version");
    if (found === layout) return;
    if (found !== 0) throw new Error(`The search index has the layout ${found}`);
    db.exec(`BEGIN;
      CREATE TABLE sessions (number INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE, seq INTEGER NOT NULL, cut_at INTEGER NOT NULL) STRICT;
      CREATE TABLE texts (
        place INTEGER PRIMARY KEY,
        session INTEGER NOT NULL REFERENCES sessions (number),
        seq INTEGER NOT NULL,
        UNIQUE (session, seq)
      ) STRICT;
      CREATE VIRTUAL TABLE words USING fts5 (
        text,
        tokenize = "unicode61 remove_diacritics 0 categories 'L* N* M* Co'",
        prefix = '2 3'
      );
      CREATE TABLE cleaning (only INTEGER PRIMARY KEY CHECK (only = 1)) STRICT;
      PRAGMA user_version = ${layout};
      COMMIT`);
  }

  /** How far each session was read, by its id. */
  sessions(): Map<string, number> {
    const rows = this.#db.prepare("SELECT id, seq FROM sessions").all();
    return new Map(rows.map((row) => [String(row.id), Number(row.seq)]));
  }

  readTo(session: string): { seq: number; cutAt: number } | undefined {
    const row = this.#numberOf.get(session);
    return row && { seq: Number(row.seq), cutAt: Number(row.cut_at) };
  }

  /**
   * Keeps the latest version of the texts, and that the session was read up to `seq` since items
   * last left it.
   */
  put(session: string, seq: number, texts: readonly IndexedText[], cutAt = 0): void {
    inTransaction(this.#db, () => {
      const number = Number(
        this.#db
          .prepare(
            "INSERT INTO sessions (id, seq, cut_at) VALUES (?, ?, ?) ON CONFLICT (id) DO UPDATE SET seq = excluded.seq, cut_at = excluded.cut_at RETURNING number",
          )
          .get(session, seq, cutAt)?.number,
      );
      for (const text of texts) this.#putText(number, text);
    });
  }

  #putText(session: number, { seq, time, text }: IndexedText) {
    const earlier = this.#placeOf.get(session, seq)?.place;
    if (earlier !== undefined) this.#remove(Number(earlier));
    if (text === null) return;
    const words = wordsOf(text.normalize("NFC").slice(0, maxIndexedLength));
    if (words.length === 0) return;
    const place = this.#freePlace(time);
    this.#addPlace.run(place, session, seq);
    this.#addWords.run(place, words.map(({ key }) => indexKey(key)).join(" "));
  }

  #freePlace(time: number): number {
    const first = Math.min(Math.max(0, Math.trunc(time)), maxTime) * placesPerMillisecond;
    for (let from = first; ; from += placesPerMillisecond) {
      const last = this.#taken.get(from, from + placesPerMillisecond)?.place;
      if (typeof last !== "number") return from;
      if (last + 1 < from + placesPerMillisecond) return last + 1;
    }
  }

  #remove(place: number) {
    this.#removeWords.run(place);
    this.#removePlace.run(place);
  }

  /** Removes up to `limit` texts of a session, and the session after its last one. True when done. */
  forget(session: string, limit: number): boolean {
    const number = this.#numberOf.get(session)?.number;
    if (number === undefined) return true;
    return inTransaction(this.#db, () => {
      this.#db.exec("INSERT OR IGNORE INTO cleaning (only) VALUES (1)");
      const places = this.#db
        .prepare("SELECT place FROM texts WHERE session = ? LIMIT ?")
        .all(number, limit);
      for (const { place } of places) this.#remove(Number(place));
      if (places.length === limit) {
        this.#db.prepare("UPDATE sessions SET seq = 0 WHERE number = ?").run(number);
        return false;
      }
      this.#db.prepare("DELETE FROM sessions WHERE number = ?").run(number);
      return true;
    });
  }

  /**
   * Takes what `forget` removed out of the files too, pausing between steps. SQLite only marks it
   * as removed until its part of the full text index is merged and the file is written anew.
   */
  *clean(): Generator<void, void> {
    const db = this.#db;
    if (db.prepare("SELECT 1 FROM cleaning").get() === undefined) return;
    const merge = db.prepare("INSERT INTO words (words, rank) VALUES ('merge', ?)");
    const changes = () => readNumber(db, "SELECT total_changes() AS n", "n");
    for (let pages = -mergedPages; ; pages = mergedPages) {
      const before = changes();
      merge.run(pages);
      if (changes() - before < mergeChanges) break;
      yield;
    }
    db.exec("VACUUM; DELETE FROM cleaning");
    db.prepare("PRAGMA wal_checkpoint(TRUNCATE)").all();
  }

  /** The texts that may hold every phrase, newest first. */
  *find(phrases: readonly Phrase[], limit: number): Generator<TextPlace> {
    let left = limit;
    for (const row of this.#find.iterate(matchOf(phrases))) {
      yield { session: String(row.session), seq: Number(row.seq) };
      if (--left === 0) return;
    }
  }

  close(): void {
    this.#db.close();
  }
}

export function removeIndex(path: string): void {
  const { db, wal, shm } = databaseFiles(path);
  for (const file of [db, wal, shm]) rmSync(file, { force: true });
}
