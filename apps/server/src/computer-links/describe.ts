import { availableParallelism, freemem, loadavg, totalmem } from "node:os";
import { agentIdSchema } from "@whaleshark/protocol";
import { z } from "zod";
import { cutString } from "../item-size.ts";
import type { StoredProject } from "../projects.ts";

const maxProjects = 200;
const maxAgents = 50;
const share = z.number().min(0).max(10_000);

/** What a computer says of itself to one whose agents may use it. */
export const describedSchema = z.object({
  projects: z
    .array(z.object({ key: z.string().max(1000), name: z.string().max(200) }))
    .max(maxProjects),
  agents: z.array(z.object({ id: agentIdSchema, isReady: z.boolean() })).max(maxAgents),
  /** Sessions that work now. */
  working: z.int().min(0).max(100_000),
  /** Load of the last minute for each processor, in percent. */
  cpuPercent: share,
  memoryFreePercent: share,
});
export type Described = z.output<typeof describedSchema>;

const percent = (part: number, whole: number) => Math.round((100 * part) / Math.max(whole, 1));

export function describe(
  projects: readonly StoredProject[],
  agents: readonly { id: string; state: string }[],
  working: number,
): Described {
  return {
    projects: projects
      .flatMap(({ name, shared }) =>
        shared?.key === undefined ? [] : [{ key: shared.key, name: cutString(name, 200) }],
      )
      .slice(0, maxProjects),
    agents: agents.slice(0, maxAgents).map(({ id, state }) => ({ id, isReady: state === "ready" })),
    working,
    cpuPercent: percent(loadavg()[0]!, availableParallelism()),
    memoryFreePercent: percent(freemem(), totalmem()),
  };
}
