import { DatabaseSync, type StatementSync } from "node:sqlite";
import { errorType, known, record } from "./index.ts";
import { operations } from "./operations.ts";

const collection = /\b(?:FROM|INTO|UPDATE)\s+(?:OR\s+\w+\s+)?"?(\w+)/i;

function describe(sql: string) {
  return {
    "db.operation.name": known("db.operation.name", /\w+/.exec(sql)?.[0]?.toUpperCase()),
    "db.collection.name": known("db.collection.name", collection.exec(sql)?.[1]),
  } as const;
}

function measured<T>(what: () => ReturnType<typeof describe>, run: () => T): T {
  if (!record.isOn) return run();
  const start = record.steady();
  let failure: unknown;
  let failed = false;
  try {
    return run();
  } catch (error) {
    failed = true;
    failure = error;
    throw error;
  } finally {
    const ms = record.steady() - start;
    const attributes = what();
    if (failed || ms >= operations.database.slowMs)
      record
        .start("database", attributes, { start: Date.now() - ms })
        .end(failed ? { "error.type": errorType(failure) } : {});
    else record.count("database", attributes, ms);
  }
}

/** The database, with the time each statement takes in the record. */
export class MeasuredDatabase extends DatabaseSync {
  override exec(sql: string): void {
    measured(
      () => describe(sql),
      () => super.exec(sql),
    );
  }

  override prepare(...args: Parameters<DatabaseSync["prepare"]>): StatementSync {
    const statement = super.prepare(...args);
    let described: ReturnType<typeof describe> | undefined;
    const what = () => (described ??= describe(args[0]));
    for (const name of ["run", "get", "all"] as const) {
      const run = statement[name].bind(statement) as (...values: unknown[]) => unknown;
      Object.defineProperty(statement, name, {
        configurable: true,
        value: (...values: unknown[]) => measured(what, () => run(...values)),
      });
    }
    return statement;
  }
}
