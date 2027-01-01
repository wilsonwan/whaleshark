import { useEffect, useMemo } from "react";
import { readSavedSetting, useSavedSetting } from "../saved-settings";
import type { Session } from "../sessions";
import type { SubagentItem } from "../timeline";

export function identity(entry: Session | SubagentItem) {
  if ("state" in entry) return JSON.stringify(["child", entry.id]);
  if (entry.on) return JSON.stringify(["away", entry.on.computer, entry.on.session]);
  return JSON.stringify(entry.child ? ["child", entry.child] : ["task", entry.id]);
}

const setting = "subagents.hidden";

export function useHidden(parent: Session, active: string[]) {
  const [saved, write] = useSavedSetting(setting);
  const prefix = JSON.stringify([parent.machine, parent.id]);
  const running = useMemo(() => new Set(active.map((id) => prefix + id)), [active, prefix]);
  useEffect(() => {
    if (saved.some((key) => running.has(key)))
      write(readSavedSetting(setting).filter((key) => !running.has(key)));
  }, [saved, running, write]);
  const hidden = new Set(saved.filter((key) => !running.has(key)));
  return {
    hidden: (entry: Session | SubagentItem) => hidden.has(prefix + identity(entry)),
    setHidden: (entry: Session | SubagentItem, hide: boolean) => {
      const key = prefix + identity(entry);
      const kept = readSavedSetting(setting).filter((id) => id !== key);
      write(hide ? [...kept, key] : kept);
    },
  };
}
