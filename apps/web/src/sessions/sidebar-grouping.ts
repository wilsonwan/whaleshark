import { useSyncExternalStore } from "react";
import { storedChoice } from "../ui/stored-choice";

export const groupingItems = [
  { value: "none", label: "None" },
  { value: "project", label: "Project" },
  { value: "machine", label: "Connection" },
] as const;

const grouping = storedChoice("whaleshark.sidebarGrouping", ["none", "project", "machine"]);

export function useSidebarGrouping() {
  return useSyncExternalStore(grouping.subscribe, grouping.read);
}

export const setSidebarGrouping = grouping.set;
