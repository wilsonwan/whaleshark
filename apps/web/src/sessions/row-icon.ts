import { useSyncExternalStore } from "react";
import { storedChoice } from "../ui/stored-choice";

export const rowIconItems = [
  { value: "project", label: "Project" },
  { value: "agent", label: "Agent" },
] as const;

const rowIcon = storedChoice("whaleshark.rowIcon", ["project", "agent"]);

export function useRowIcon() {
  return useSyncExternalStore(rowIcon.subscribe, rowIcon.read);
}

export const setRowIcon = rowIcon.set;
