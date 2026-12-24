import type { DatabaseSync } from "node:sqlite";
import {
  compareStamps,
  isOldRemoval,
  isTooFarAhead,
  lowestStamp,
  maxSavedSettingNameBytes,
  maxSavedSettings,
  maxSavedSettingsBytes,
  maxSavedSettingValueBytes,
  savedSettingRefusals,
  type Result,
  type SavedSetting,
  type SettingStamp,
  nextStamp,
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
        stamp: usableStamp(stampOf(row), now),
      }));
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

  /**
   * Keeps values of this server itself, inside the caller's transaction. The limits are for what
   * comes from elsewhere. With `lowest` they are from before there were stamps, and one that is
   * kept already stays.
   */
  change(
    values: ReadonlyMap<string, unknown>,
    by: string,
    { lowest = false }: { lowest?: boolean } = {},
  ): SavedSetting[] {
    const read = this.#db.prepare(`SELECT at, count, "by" FROM saved_settings WHERE name = ?`);
    const changed: SavedSetting[] = [];
    for (const [name, value] of values) {
      const row = read.get(name);
      if (row && lowest) continue;
      const stamp = lowest ? lowestStamp(by) : nextStamp(row && stampOf(row), this.#now(), by);
      this.#write(name, JSON.stringify(value), stamp);
      changed.push({ name, value, stamp });
    }
    return changed;
  }

  /** Keeps a value of this server itself unless the one that is kept is newer. */
  offer(name: string, value: unknown, stamp: SettingStamp): SavedSetting[] {
    const row = this.#db
      .prepare(`SELECT at, count, "by" FROM saved_settings WHERE name = ?`)
      .get(name);
    if (row && compareStamps(usableStamp(stampOf(row), this.#now()), stamp) >= 0) return [];
    this.#write(name, JSON.stringify(value), stamp);
    return [{ name, value, stamp }];
  }

  /** Forgets that settings of projects were removed, once every device heard of it. */
  forgetOldRemovals(): void {
    const forget = this.#db.prepare("DELETE FROM saved_settings WHERE name = ?");
    const removed = this.#db
      .prepare(`SELECT name, at, count, "by" FROM saved_settings WHERE value = 'null'`)
      .all();
    for (const row of removed) {
      const name = String(row.name);
      if (isOldRemoval({ name, value: null, stamp: stampOf(row) }, this.#now())) forget.run(name);
    }
  }

  #write(name: string, text: string, { at, count, by }: SettingStamp) {
    this.#db
      .prepare(
        `INSERT OR REPLACE INTO saved_settings (name, value, at, count, "by") VALUES (?, ?, ?, ?, ?)`,
      )
      .run(name, text, at, count, by);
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
    if (isOldRemoval({ name, value, stamp }, now)) return savedSettingRefusals.older;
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
    this.#write(name, text, stamp);
    room.settings = settings;
    room.bytes = bytes;
    return "kept";
  }
}

const usableStamp = (stamp: SettingStamp, now: number) =>
  isTooFarAhead(stamp, now) ? lowestStamp(stamp.by) : stamp;

const stampOf = (row: Record<string, unknown>): SettingStamp => ({
  at: Number(row.at),
  count: Number(row.count),
  by: String(row.by),
});
