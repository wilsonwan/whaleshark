import type { ReactNode } from "react";
import { useThread } from "./chat-threads";

/** Words of the coordinator about a thread, struck through while that is resolved. */
export function ThreadEntry({ id, draw }: { id: string; draw: (className?: string) => ReactNode }) {
  return draw(useThread(id)?.state === "resolved" ? "text-muted line-through" : undefined);
}
