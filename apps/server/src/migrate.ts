import type { DatabaseSync } from "node:sqlite";
import {
  isBusyError,
  isDamageError,
  isStorageError,
  lockedMessage,
  readNumber,
} from "./database.ts";
import { ExitError, exitCode } from "./exit.ts";
import { log } from "./log.ts";
import type { Migration } from "./migrations.ts";

export interface MigrateOptions {
  db: DatabaseSync;
  path: string;
  /** The migrations to apply: every one after the database's version, in order. */
  pending: readonly Migration[];
  from: number;
  /** Words for the log and messages about the backup kept for this start, if one was taken. */
  backupNote: string;
}

/**
 * Applies the pending migrations in one transaction, started with `BEGIN IMMEDIATE`, with foreign
 * key enforcement off. The transaction checks the foreign keys, sets `user_version` to the last
 * migration's number and commits. On any failure it is rolled back, so the database is either at
 * the new version or at the one it had, never between.
 */
export function runMigrations({ db, path, pending, from, backupNote }: MigrateOptions): void {
  const last = pending.at(-1);
  if (last === undefined) return;
  const to = last.number;
  log(
    `Running ${pending.length === 1 ? "1 migration" : `${pending.length} migrations`} on ${path}, from version ${from} to version ${to}`,
  );
  db.exec("PRAGMA foreign_keys = OFF");
  try {
    try {
      db.exec("BEGIN IMMEDIATE");
    } catch (error) {
      throw storageFailure(error, `start the migrations on ${path}`);
    }
    let current: Migration | undefined;
    let escaped = false;
    try {
      for (const migration of pending) {
        current = migration;
        log(`Running migration ${migration.number}: ${migration.name}`);
        const returned: unknown = migration.run(db);
        if (isThenable(returned)) {
          escaped = true;
          // Whatever it does later fails on the closed database, and is not reported again.
          returned.then(undefined, () => {});
          throw new Error(
            "it returned a promise, so part of its work would run after the transaction: a migration body finishes its work before it returns",
          );
        }
      }
      current = undefined;
      const broken = db.prepare("PRAGMA foreign_key_check").all();
      if (broken.length > 0) {
        const first = broken[0];
        throw new ForeignKeyFailure(
          `the foreign key check after migration ${to} found ${broken.length} ${broken.length === 1 ? "row" : "rows"} that ${broken.length === 1 ? "breaks a foreign key" : "break a foreign key"}, the first in table ${String(first?.table)} at row ${String(first?.rowid)}, which refers to table ${String(first?.parent)}`,
        );
      }
      db.exec(`PRAGMA user_version = ${to}`);
      db.exec("COMMIT");
    } catch (error) {
      if (db.isTransaction) db.exec("ROLLBACK");
      const failure = migrationFailure(error, {
        db,
        path,
        from,
        failed: current,
        last: to,
        backupNote,
      });
      // A body that went on in the background must not reach the database after the rollback.
      if (escaped) db.close();
      throw failure;
    }
  } finally {
    if (db.isOpen) db.exec("PRAGMA foreign_keys = ON");
  }
  log(`Migrated the database ${path} from version ${from} to version ${to}`);
}

class ForeignKeyFailure extends Error {}

function isThenable(value: unknown): value is PromiseLike<unknown> {
  return (
    (typeof value === "object" || typeof value === "function") &&
    value !== null &&
    typeof (value as { then?: unknown }).then === "function"
  );
}

function migrationFailure(
  error: unknown,
  context: {
    db: DatabaseSync;
    path: string;
    from: number;
    failed: Migration | undefined;
    last: number;
    backupNote: string;
  },
): ExitError {
  const { path, from, failed, last, backupNote } = context;
  const which =
    error instanceof ForeignKeyFailure
      ? `The migrations to version ${last} failed: ${error.message}`
      : failed
        ? `Migration ${failed.number} (${failed.name}) failed: ${describe(error)}`
        : `The migrations to version ${last} failed as they committed: ${describe(error)}`;
  const version = safeVersion(context.db) ?? from;
  const left = `The database ${path} is left at version ${version}.${backupNote ? ` ${backupNote}` : ""}`;
  if (isDamageError(error)) return new ExitError(exitCode.damaged, `${which}\n${left}`);
  if (isStorageError(error)) return new ExitError(exitCode.unusable, `${which}\n${left}`);
  return new ExitError(exitCode.migrationFailed, `${which}\n${left}`);
}

function storageFailure(error: unknown, what: string): unknown {
  if (isBusyError(error)) return new ExitError(exitCode.unusable, lockedMessage(what));
  if (isStorageError(error)) {
    return new ExitError(exitCode.unusable, `Cannot ${what}: ${describe(error)}`);
  }
  if (isDamageError(error)) {
    return new ExitError(
      exitCode.damaged,
      `Cannot ${what}: the database is damaged: ${describe(error)}`,
    );
  }
  return error;
}

function safeVersion(db: DatabaseSync): number | undefined {
  try {
    return readNumber(db, "PRAGMA user_version", "user_version");
  } catch {
    return undefined;
  }
}

function describe(error: unknown): string {
  return error instanceof Error ? (error.stack ?? error.message) : String(error);
}
