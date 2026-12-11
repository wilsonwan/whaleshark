import type { DatabaseSync } from "node:sqlite";
import {
  permissionModeSchema,
  projectTrustSchema,
  settingsEntityId,
  type ParsedParams,
  type SettingsValues,
} from "@whaleshark/protocol";
import type { Directory } from "./directory.ts";
import { inTransaction } from "./session-store.ts";

export const defaultSettings: SettingsValues = {
  defaultPermissionMode: "full-access",
  defaultProjectTrust: "ask",
};

interface ValueSchema<T> {
  safeParse(value: unknown): { success: true; data: T } | { success: false };
}

const valueSchemas: { [Name in keyof SettingsValues]: ValueSchema<SettingsValues[Name]> } = {
  defaultPermissionMode: permissionModeSchema,
  defaultProjectTrust: projectTrustSchema,
};

const names = Object.keys(valueSchemas) as (keyof SettingsValues)[];

export interface SettingsOptions {
  db: DatabaseSync;
  directory: Directory;
  log: (line: string) => void;
}

/**
 * The machine's settings: stored in the database, one row for each setting that was changed, with
 * its value as JSON, and put in the directory as the one `settings` entity.
 */
export class Settings {
  #options: SettingsOptions;
  #values: SettingsValues = { ...defaultSettings };

  constructor(options: SettingsOptions) {
    this.#options = options;
  }

  get values(): SettingsValues {
    return this.#values;
  }

  /**
   * Reads the stored settings and puts the entity in the directory. A value this server does not
   * know gets the default, with one log line naming the setting. A row of a name it does not know
   * is left alone.
   */
  load(): void {
    const { db, log } = this.#options;
    const rows = db
      .prepare(
        `SELECT name, value FROM settings WHERE name IN (${names.map(() => "?").join(", ")})`,
      )
      .all(...names);
    const values: Record<string, unknown> = { ...defaultSettings };
    for (const row of rows) {
      const name = String(row.name) as keyof SettingsValues;
      const value = parse(String(row.value), valueSchemas[name]);
      if (value === undefined) {
        log(
          `The stored setting ${name} holds a value this server does not know, so it uses the default`,
        );
      } else {
        values[name] = value;
      }
    }
    this.#values = values as unknown as SettingsValues;
    this.#put();
  }

  /** Stores every setting given in one transaction, then changes the directory once. */
  update(params: ParsedParams<"settings.update">): void {
    const given = names.flatMap((name) => {
      const value = params[name];
      return value === undefined ? [] : [[name, value] as const];
    });
    inTransaction(this.#options.db, () => {
      const upsert = this.#options.db.prepare(
        "INSERT INTO settings (name, value) VALUES (?, ?) ON CONFLICT (name) DO UPDATE SET value = excluded.value",
      );
      for (const [name, value] of given) upsert.run(name, JSON.stringify(value));
    });
    this.#values = { ...this.#values, ...Object.fromEntries(given) };
    this.#put();
    for (const [name, value] of given) this.#options.log(`Set the setting ${name} to ${value}`);
  }

  #put(): void {
    this.#options.directory.put({ kind: "settings", id: settingsEntityId, data: this.#values });
  }
}

function parse<T>(text: string, schema: ValueSchema<T>): T | undefined {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  const parsed = schema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}
