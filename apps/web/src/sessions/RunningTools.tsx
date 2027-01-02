import { createContext, useState, useEffect, type ReactNode } from "react";
import type { TimelineItem, TimelinePage } from "../timeline";
import { useSource } from "./data";

/** The tools of a session that run now. */
export const RunningTools = createContext<readonly TimelineItem[]>([]);

export function RunningToolsOf({ session, children }: { session: string; children: ReactNode }) {
  const source = useSource();
  const [tools, setTools] = useState<readonly TimelineItem[]>([]);
  useEffect(() => {
    const running = new Map<string, TimelineItem>();
    const load = ({ items }: TimelinePage) => {
      running.clear();
      for (const item of items)
        if (item.kind === "tool" && item.status === "running") running.set(item.id, item);
      setTools([...running.values()]);
    };
    return source.subscribeTimeline(session, {
      item(item) {
        if (item.kind !== "tool") return;
        if (item.status === "running") running.set(item.id, item);
        else if (!running.delete(item.id)) return;
        setTools([...running.values()]);
      },
      held: load,
      reload: load,
    });
  }, [source, session]);
  return <RunningTools.Provider value={tools}>{children}</RunningTools.Provider>;
}
