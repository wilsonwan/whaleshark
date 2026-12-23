import type { DatabaseSync } from "node:sqlite";
import type { SavedSetting } from "@whaleshark/protocol";
import type { Handlers } from "../methods.ts";
import { SavedSettingsKeeper } from "./keeper.ts";

/** Answers for the settings that follow a person. Only a connection reaches them, no agent tool. */
export function savedSettingsHandlers(
  db: DatabaseSync,
  now: () => number,
): Pick<Handlers, "savedSettings.subscribe" | "savedSettings.put"> {
  const keeper = new SavedSettingsKeeper(db, now);
  const followers = new Map<object, (settings: SavedSetting[]) => void>();
  return {
    "savedSettings.subscribe": (_params, call) => {
      const follower = (settings: SavedSetting[]) =>
        call.sendEvent("savedSettings.changed", { settings });
      call.subscribe("saved-settings", () => {
        if (followers.get(call.transfers) === follower) followers.delete(call.transfers);
      });
      followers.set(call.transfers, follower);
      return { settings: keeper.list() };
    },
    "savedSettings.put": ({ settings }, call) => {
      const { kept, refused } = keeper.put(settings);
      if (kept.length)
        for (const [connection, tell] of followers) if (connection !== call.transfers) tell(kept);
      return { refused };
    },
  };
}
