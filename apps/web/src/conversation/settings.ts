import { readSavedSetting } from "../saved-settings/store";
import type { ReadLength } from "./answer";

export interface ConversationSettings {
  /** How long a pause ends a message, in milliseconds. */
  pauseMs: number;
  read: ReadLength;
}

export function readConversationSettings(): ConversationSettings {
  return {
    pauseMs: readSavedSetting("conversation.pause"),
    read: readSavedSetting("conversation.read"),
  };
}
