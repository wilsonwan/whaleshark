import type { DatabaseSync } from "node:sqlite";
import {
  compareStamps,
  isTooFarAhead,
  maxSavedSettingNameBytes,
  maxSavedSettings,
  maxSavedSettingsBytes,
  maxSavedSettingValueBytes,
  savedSettingRefusals,
  type Result,
  type SavedSetting,
  type SettingStamp,
} from "@whaleshark/protocol";
import { inTransaction } from "../session-store.ts";

type Refused = Result<"savedSettings.put">["refused"];

/**
 * The server's copy of the settings that follow a person. It compares stamps and nothing else: a
 * name or value it does not know is kept as it came.
 */
export class SavedSettingsKeeper {
  readonly #db: DatabaseSync;
  readonly #now: () => number;

  constructor(db: DatabaseSync, now: () => number) {
    this.#db = db;
    this.#now = now;
  }

  list(): SavedSetting[] {
    const now = this.#now();
    return this.#db
      .prepare(`SELECT name, value, at, count, "by" FROM saved_settings ORDER BY name`)
      .all()
      .map((row) => ({
        name: String(row.name),
        value: JSON.parse(String(row.value)) as unknown,
        stamp: stampOf(row),
      }))
      .filter(({ stamp }) => !isTooFarAhead(stamp, now));
  }

  /** Keeps each setting that is newer than the one kept, and says why it refused another. */
  put(settings: readonly SavedSetting[]): { kept: SavedSetting[]; refused: Refused } {
    const kept: SavedSetting[] = [];
    const refused: Refused = [];
    inTransaction(this.#db, () => {
      const room = this.#room();
      for (const setting of settings) {
        const outcome = this.#keep(setting, room);
        if (outcome === "kept") kept.push(setting);
        else if (outcome !== "same") refused.push({ name: setting.name, reason: outcome });
      }
    });
    return { kept, refused };
  }

  #room() {
    const row = this.#db
      .prepare(
        "SELECT count(*) AS settings, coalesce(sum(octet_length(name) + octet_length(value)), 0) AS bytes FROM saved_settings",
      )
      .get()!;
    return { settings: Number(row.settings), bytes: Number(row.bytes) };
  }

  #keep(
    { name, value, stamp }: SavedSetting,
    room: { settings: number; bytes: number },
  ): "kept" | "same" | (typeof savedSettingRefusals)[keyof typeof savedSettingRefusals] {
    const now = this.#now();
    const text = JSON.stringify(value);
    const nameBytes = Buffer.byteLength(name);
    const valueBytes = Buffer.byteLength(text);
    if (nameBytes > maxSavedSettingNameBytes || valueBytes > maxSavedSettingValueBytes)
      return savedSettingRefusals.tooLarge;
    if (isTooFarAhead(stamp, now)) return savedSettingRefusals.ahead;
    const row = this.#db
      .prepare(
        `SELECT at, count, "by", octet_length(value) AS bytes FROM saved_settings WHERE name = ?`,
      )
      .get(name);
    const before = row && stampOf(row);
    if (before && !isTooFarAhead(before, now)) {
      const order = compareStamps(stamp, before);
      if (order === 0) return "same";
      if (order < 0) return savedSettingRefusals.older;
    }
    const settings = room.settings + (row ? 0 : 1);
    const bytes = room.bytes + valueBytes + (row ? -Number(row.bytes) : nameBytes);
    if (settings > maxSavedSettings || bytes > maxSavedSettingsBytes)
      return savedSettingRefusals.full;
    this.#db
      .prepare(
        `INSERT OR REPLACE INTO saved_settings (name, value, at, count, "by") VALUES (?, ?, ?, ?, ?)`,
      )
      .run(name, text, stamp.at, stamp.count, stamp.by);
    room.settings = settings;
    room.bytes = bytes;
    return "kept";
  }
}

const stampOf = (row: Record<string, unknown>): SettingStamp => ({
  at: Number(row.at),
  count: Number(row.count),
  by: String(row.by),
});
