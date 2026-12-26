import type { SessionLinks, Params } from "@whaleshark/protocol";
import type { TimelineItem } from "../timeline";
import type { Agent, QueueEntry } from "./data";
import type { Session } from "./model";

interface Copy {
  row: Session;
  links?: SessionLinks;
  items: readonly TimelineItem[];
  queue: readonly QueueEntry[];
}
export interface Computer {
  id: string;
  name: string;
  projectExists: (id: string) => boolean;
  sessions: () => readonly Session[];
  agents: readonly Agent[];
  put: (rows: Session[]) => void;
  copy: (row: Session) => Copy;
  receive: (copy: Copy) => void;
  write: (
    id: string,
    item: Omit<Extract<TimelineItem, { kind: "session-move" }>, "seq" | "rev">,
  ) => void;
  archive: (id: string) => void;
}
type Expect = Params<"sessions.expectMove">;
export function mockNetwork() {
  return {
    computers: new Map<string, Computer>(),
    tickets: new Map<string, { params: Expect; to: Computer; expires: number }>(),
  };
}
export interface MockComputer {
  network: ReturnType<typeof mockNetwork>;
  id: string;
  name: string;
}
