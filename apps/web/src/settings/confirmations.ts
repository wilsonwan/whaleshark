import { readSavedSetting } from "../saved-settings/store";

export const confirmations = {
  archive: {
    name: "Ask before archiving a session",
    description: "Asks when archiving a session also archives its subagent sessions.",
  },
  deleteAutomation: {
    name: "Ask before deleting an automation",
    description: "Deleting an automation also deletes its run history.",
  },
  stopAgent: {
    name: "Ask before stopping an agent that is working",
    description: "Asks when the agent is waiting on background work that stopping would end.",
  },
  closeTerminal: {
    name: "Ask before closing a terminal that is running something",
    description: "Closing a terminal ends what runs in it.",
  },
} as const;

export type Confirmation = keyof typeof confirmations;

/** Whether to ask before this action. */
export function asksFirst(confirmation: Confirmation) {
  return readSavedSetting(`ask.${confirmation}`);
}
