import { useSyncExternalStore } from "react";
const key = "whaleshark.sidebarGrouping";
export const groupingItems = [
  { value: "none", label: "None" },
  { value: "project", label: "Project" },
  { value: "machine", label: "Connection" },
] as const;
type Grouping = (typeof groupingItems)[number]["value"];
const listeners = new Set<() => void>();
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
let fallback: Grouping = "none";
function read(): Grouping {
  try {
    const value = localStorage.getItem(key);
    return value === "project" || value === "machine" ? value : "none";
  } catch {
    return fallback;
  }
}
export function useSidebarGrouping() {
  return useSyncExternalStore(subscribe, read);
}
export function setSidebarGrouping(value: Grouping) {
  try {
    localStorage.setItem(key, value);
  } catch {
    fallback = value;
  }
  for (const listener of listeners) listener();
}
