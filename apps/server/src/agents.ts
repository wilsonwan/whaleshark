import type { AgentAdapter } from "./adapter.ts";

/**
 * The agents the production server offers. There is none yet: the first real agent comes with
 * its own adapter. The scripted fake agent is not here, because it is never offered to users;
 * only the test entry passes it to the start code.
 */
export const agents: readonly AgentAdapter[] = [];
