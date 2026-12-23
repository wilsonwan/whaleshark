import { readSavedSetting } from "../saved-settings/store";

/** Each with other words people may search it by, among them its name in earlier versions. */
export const confirmations = {
  archive: {
    name: "Before archiving a session with subagents",
    terms: "ask before archiving a session",
    description: "They are archived with it",
  },
  deleteAutomation: {
    name: "Before deleting an automation",
    terms: "ask before deleting an automation run history",
    description: "Its list of runs goes too",
  },
  stopAgent: {
    name: "Before stopping an agent that waits for something",
    terms: "ask before stopping an agent that is working background work",
    description: "Stopping it ends that work too",
  },
  closeTerminal: {
    name: "Before closing a terminal that is busy",
    terms: "ask before closing a terminal that is running something",
    description: "What runs in it ends",
  },
} as const;

export type Confirmation = keyof typeof confirmations;

/** Whether to ask before this action. */
export function asksFirst(confirmation: Confirmation) {
  return readSavedSetting(`ask.${confirmation}`);
}
