import type { Terminal } from "@whaleshark/protocol";

export function terminalRecord(patch: Partial<Terminal> = {}): Terminal {
  return {
    id: "t1",
    target: { session: "s1" },
    name: "Terminal 1",
    title: null,
    folder: "/code/p1",
    cols: 80,
    rows: 24,
    state: "running",
    startedBy: "user",
    agentInputAt: null,
    offset: 0,
    createdAt: 1,
    ...patch,
  };
}
