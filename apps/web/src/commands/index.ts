import { useSavedSetting } from "../saved-settings";
import { commandById } from "./registry";

export function useCommandShortcut(id: string) {
  useSavedSetting("keyboard.shortcuts");
  return commandById(id).shortcut;
}
export { acceptsNative, browserKeys, recordedKeys, refusal, overlap, isPlace } from "./choices";
export {
  descriptions,
  parseRule,
  ruleText,
  type Condition,
  type Rule,
  type Group,
} from "./conditions";
export { folderCommandId } from "./folder-id";
export { useFolderCommands } from "./folder-commands";
export { shortcutGroups, type Shortcut } from "./groups";
export {
  differentKeys,
  freePlace,
  isKept,
  type KeyChoices,
  type WithKeys,
  keysInPlace,
  sameKeys,
  withKeys,
  withoutKeys,
  withUsualKeys,
} from "./chosen-keys";
export { settleFocus } from "./settle-focus";
export { registerSendNext } from "./send-next";
export { giveThreadActs } from "./thread-acts";
export {
  type AppCommand,
  allCommands,
  commandById,
  commands,
  commandsWith,
  openAfterSend,
  runCommand,
  shownComposer,
} from "./registry";
export { eventKey, matchesShortcut, shortcutId } from "./shortcuts";
export { handleShortcut } from "./keyboard";
export { setInDesktopApp } from "./in-desktop";
