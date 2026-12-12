import { z } from "zod";
import type { DatabaseSync } from "node:sqlite";
import {
  subagentSettings,
  branchPrefixSchema,
  defaultBranchPrefix,
  maxSettingsBytes,
  permissionModeSchema,
  priceOverridesSchema,
  projectTrustSchema,
  settingsEntityId,
  type ParsedParams,
  type SettingsValues,
  worktreeFolderSchema,
} from "@whaleshark/protocol";
import type { Directory } from "./directory.ts";
import { inTransaction } from "./session-store.ts";

export const defaultSubagentSettings = {
  subagentDepth: 4,
  subagentsRunning: 4,
  subagentFailures: 3,
};

export const defaultSettings: SettingsValues = {
  ...defaultSubagentSettings,
  continueAfterLimit: false,
  snoozeUntilLimit: false,
  worktreeSweep: false,
  worktreeIdleDays: 14,
  defaultPermissionMode: "full-access",
  defaultProjectTrust: "ask",
  worktreeFolder: null,
  branchPrefix: defaultBranchPrefix,
  allowPortForwardStreams: true,
};

interface ValueSchema<T> {
  safeParse(value: unknown): { success: true; data: T } | { success: false };
}

const valueSchemas: { [Name in keyof SettingsValues]-?: ValueSchema<SettingsValues[Name]> } = {
  defaultPermissionMode: permissionModeSchema,
  defaultProjectTrust: projectTrustSchema,
  worktreeFolder: worktreeFolderSchema.nullable(),
  branchPrefix: branchPrefixSchema,
  priceOverrides: priceOverridesSchema,
  ...subagentSettings,
  continueAfterLimit: z.boolean(),
  snoozeUntilLimit: z.boolean(),
  worktreeSweep: z.boolean(),
  worktreeIdleDays: z.int().min(1).max(365),
  allowPortForwardStreams: z.boolean(),
};

const unloggedValues: ReadonlySet<keyof SettingsValues> = new Set([
  "worktreeFolder",
  "branchPrefix",
  "priceOverrides",
]);

const names = Object.keys(valueSchemas) as (keyof SettingsValues)[];

export interface SettingsOptions {
  db: DatabaseSync;
  directory: Directory;
  log: (line: string) => void;
}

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
   * An invalid value disables forwarding. Other invalid settings get their default.
   * A row of a name this server does not know is left alone.
   */
  load(): void {
    const { db, log } = this.#options;
    const rows = db
      .prepare(
        `SELECT name, CASE WHEN name IN ('priceOverrides','allowPortForwardStreams') AND octet_length(value) > ?
           THEN NULL ELSE value END AS value
         FROM settings WHERE name IN (${names.map(() => "?").join(", ")})`,
      )
      .all(maxSettingsBytes, ...names);
    const values: Record<string, unknown> = { ...defaultSettings };
    for (const row of rows) {
      const name = String(row.name) as keyof SettingsValues;
      const value = parse<unknown>(String(row.value), valueSchemas[name]);
      if (value === undefined && name === "allowPortForwardStreams") {
        values[name] = false;
        log("The stored allowPortForwardStreams value is invalid, so port forwarding is off");
      } else if (value === undefined) {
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

  update(params: ParsedParams<"settings.update">): void {
    const given = names.flatMap((name) => {
      const value = params[name];
      return value === undefined ? [] : [[name, value] as const];
    });
    inTransaction(this.#options.db, () => {
      if (params.continueAfterLimit === false)
        this.#options.db.exec(
          "UPDATE sessions SET continue_at = NULL WHERE continue_at IS NOT NULL",
        );
      const upsert = this.#options.db.prepare(
        "INSERT INTO settings (name, value) VALUES (?, ?) ON CONFLICT (name) DO UPDATE SET value = excluded.value",
      );
      for (const [name, value] of given) upsert.run(name, JSON.stringify(value));
    });
    this.#values = { ...this.#values, ...Object.fromEntries(given) };
    this.#put();
    for (const [name, value] of given) {
      if (unloggedValues.has(name) || typeof value !== "string")
        this.#options.log(`Set the setting ${name}`);
      else this.#options.log(`Set the setting ${name} to ${value}`);
    }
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
