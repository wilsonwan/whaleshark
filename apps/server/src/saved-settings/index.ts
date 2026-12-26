import { randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  serverSettingName,
  splitServerSettingName,
  type SavedSetting,
  type SettingParts,
} from "@whaleshark/protocol";
import { readServerId } from "../machine.ts";
import type { Handlers } from "../methods.ts";
import { SavedSettingsKeeper } from "./keeper.ts";

type Guard = (value: unknown, phone: string) => string | undefined;

type SavedSettingsHandlers = Pick<Handlers, "savedSettings.subscribe" | "savedSettings.put">;

/**
 * The settings that follow a person, as this server keeps them, and among them the ones that the
 * server uses itself. Only a connection reaches the rest, no agent tool.
 */
export class SavedSettings {
  readonly #keeper: SavedSettingsKeeper;
  readonly #db: DatabaseSync;
  readonly #run = randomBytes(4).toString("hex");
  readonly #followers = new Map<object, (settings: SavedSetting[]) => void>();
  readonly #uses = new Map<string, () => void>();
  readonly #guards = new Map<string, Guard>();
  readonly #watched = new Map<string, () => void>();

  constructor(db: DatabaseSync, now: () => number) {
    this.#keeper = new SavedSettingsKeeper(db, now);
    this.#db = db;
  }

  get #by() {
    return `server-${readServerId(this.#db)}-${this.#run}`;
  }

  /** The parts kept of a setting or list of the server. A part that was removed is null. */
  parts(setting: string): Map<string, unknown> {
    return new Map(
      this.#keeper.list().flatMap(({ name, value }): [string, unknown][] => {
        const own = splitServerSettingName(name);
        return own?.setting === setting ? [[own.part, value]] : [];
      }),
    );
  }

  /** What is kept under exactly this name, or undefined. */
  kept(name: string): SavedSetting | undefined {
    return this.#keeper.list().find((setting) => setting.name === name);
  }

  value(name: string): unknown {
    return this.kept(name)?.value;
  }

  /** Calls the listener after an app brought a change of the setting with exactly this name. */
  onKept(name: string, listener: () => void, guard?: Guard) {
    if (guard) this.#guards.set(name, guard);
    this.#watched.set(name, listener);
  }

  /** Calls the listener after an app brought a change of the setting or list. */
  onTaken(setting: string, listener: () => void) {
    this.#uses.set(setting, listener);
  }

  /**
   * Keeps a change of parts made on this server, inside the caller's transaction, with null for one
   * removed. Give the result to `tell` once the transaction is through.
   */
  change(setting: string, parts: SettingParts): SavedSetting[] {
    return this.#keeper.change(this.#named(setting, parts), this.#by);
  }

  /**
   * Offers a part that nobody knows when it was chosen, inside the caller's transaction. A dated
   * change on any computer is newer. Of several such offers the one with the latest `lastUse`, in
   * milliseconds since the epoch, wins. Give the result to `tell`.
   */
  offer(setting: string, part: string, value: unknown, lastUse: number): SavedSetting[] {
    return this.#keeper.offer(serverSettingName(setting, part), value, {
      at: 0,
      count: Math.max(1, lastUse),
      by: this.#by,
    });
  }

  forgetOldRemovals() {
    this.#keeper.forgetOldRemovals();
  }

  /** Keeps parts from before there were stamps, where none are kept yet. */
  keepEarlier(setting: string, parts: SettingParts) {
    this.#keeper.change(this.#named(setting, parts), this.#by, { lowest: true });
  }

  #named(setting: string, parts: SettingParts) {
    return new Map([...parts].map(([part, value]) => [serverSettingName(setting, part), value]));
  }

  tell(settings: SavedSetting[], except?: object) {
    if (!settings.length) return;
    for (const [connection, follower] of this.#followers)
      if (connection !== except) follower(settings);
  }

  readonly handlers: SavedSettingsHandlers = {
    "savedSettings.subscribe": (_params, call) => {
      const follower = (settings: SavedSetting[]) =>
        call.sendEvent("savedSettings.changed", { settings });
      call.subscribe("saved-settings", () => {
        if (this.#followers.get(call.transfers) === follower)
          this.#followers.delete(call.transfers);
      });
      this.#followers.set(call.transfers, follower);
      return { settings: this.#keeper.list() };
    },
    "savedSettings.put": ({ settings }, call) => {
      const blocked: { name: string; reason: string }[] = [];
      const allowed = settings.filter(({ name, value }) => {
        const reason = call.phone && this.#guards.get(name)?.(value, call.phone);
        if (reason) blocked.push({ name, reason });
        return !reason;
      });
      const { kept, refused } = this.#keeper.put(allowed);
      refused.push(...blocked);
      this.tell(kept, call.transfers);
      const taken = new Set(kept.map(({ name }) => splitServerSettingName(name)?.setting));
      for (const setting of taken) if (setting !== undefined) this.#uses.get(setting)?.();
      for (const { name } of kept) this.#watched.get(name)?.();
      return { refused };
    },
  };
}
