import { useSavedSetting } from "../saved-settings";
import { commandById } from "./registry";

export function useCommandShortcut(id: string) {
  useSavedSetting("keyboard.shortcuts");
  return commandById(id).shortcut;
}
export { acceptsNative, browserKeys, recordedKeys, refusal, overlap } from "./choices";
export { shortcutGroups } from "./groups";
export { registerSendNext } from "./send-next";
export { giveThreadActs } from "./thread-acts";
export { commandById, commands, openAfterSend, runCommand } from "./registry";
export { eventKey, matchesShortcut } from "./shortcuts";
export { handleShortcut } from "./keyboard";
