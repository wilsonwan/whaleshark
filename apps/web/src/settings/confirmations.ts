import { useSyncExternalStore } from "react";
import { storedChoice } from "../ui/stored-choice";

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

const choices = Object.fromEntries(
  Object.keys(confirmations).map((key) => [
    key,
    storedChoice(`whaleshark.confirm.${key}`, ["on", "off"]),
  ]),
) as Record<Confirmation, ReturnType<typeof storedChoice<"on" | "off">>>;

/** Whether to ask before this action, as set in this browser. On until turned off. */
export function asksFirst(confirmation: Confirmation) {
  return choices[confirmation].read() === "on";
}

export function useAsksFirst(confirmation: Confirmation) {
  const choice = choices[confirmation];
  return useSyncExternalStore(choice.subscribe, choice.read) === "on";
}

export function setAsksFirst(confirmation: Confirmation, ask: boolean) {
  choices[confirmation].set(ask ? "on" : "off");
}
