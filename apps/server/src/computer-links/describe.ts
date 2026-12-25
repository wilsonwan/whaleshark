import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { availableParallelism, freemem, loadavg, totalmem } from "node:os";
import { agentIdSchema, maxAgentsAtOnce, shareTurns } from "@whaleshark/protocol";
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
  agents: z
    .array(z.object({ id: agentIdSchema, isReady: z.boolean(), isAtLimit: z.boolean().optional() }))
    .max(maxAgents),
  /** Sessions that work now. */
  working: z.int().min(0).max(100_000),
  /** Load of the last minute for each processor, in percent. */
  cpuPercent: share,
  memoryFreePercent: share,
  /** The part of the last minute in which work waited for the computer. Only Linux tells. */
  waitPercent: share.optional(),
  /** Absent from a server that cannot be chosen, as is the next one. */
  turn: z.enum(shareTurns).catch("normal").optional(),
  atOnce: z.int().min(1).max(maxAgentsAtOnce).optional(),
});
export type Described = z.output<typeof describedSchema>;

const percent = (part: number, whole: number) => Math.round((100 * part) / Math.max(whole, 1));

const gibibyte = 1024 ** 3;

/** One agent for every two processors and every 3 GB of memory, whichever is fewer. */
export function agentsBySize(processors = availableParallelism(), memory = totalmem()): number {
  const fitting = Math.floor(Math.min(processors / 2, memory / gibibyte / 3));
  return Math.min(Math.max(fitting, 1), maxAgentsAtOnce);
}

/** The most that anything waited in the last minute, of the files in `/proc/pressure`. */
export function waitOf(files: readonly string[]): number {
  const shares = files.map((text) => Number(/^some .*\bavg60=([\d.]+)/m.exec(text)?.[1] ?? 0));
  return Math.round(Math.max(0, ...shares));
}

async function waitNow(): Promise<number | undefined> {
  try {
    const files = ["cpu", "memory", "io"].map((name) => readFile(`/proc/pressure/${name}`, "utf8"));
    return waitOf(await Promise.all(files));
  } catch {
    return undefined;
  }
}

/** On a Mac, `freemem` leaves out the memory that macOS gives back when a program needs it. */
function memoryFreeNow(): Promise<number> {
  const plain = percent(freemem(), totalmem());
  if (process.platform !== "darwin") return Promise.resolve(plain);
  return new Promise((resolve) => {
    const args = ["-n", "kern.memorystatus_level"];
    execFile("/usr/sbin/sysctl", args, { timeout: 2000 }, (error, stdout) => {
      const level = Number.parseInt(stdout, 10);
      resolve(!error && level >= 0 && level <= 100 ? level : plain);
    });
  });
}

export async function describe(
  projects: readonly StoredProject[],
  agents: readonly { id: string; state: string }[],
  working: number,
  isAtLimit: (agent: string) => boolean,
): Promise<Described> {
  const [memoryFreePercent, waitPercent] = await Promise.all([memoryFreeNow(), waitNow()]);
  return {
    projects: projects
      .flatMap(({ name, shared }) =>
        shared?.key === undefined ? [] : [{ key: shared.key, name: cutString(name, 200) }],
      )
      .slice(0, maxProjects),
    agents: agents.slice(0, maxAgents).map(({ id, state }) => ({
      id,
      isReady: state === "ready",
      ...(isAtLimit(id) && { isAtLimit: true }),
    })),
    working,
    cpuPercent: percent(loadavg()[0]!, availableParallelism()),
    memoryFreePercent,
    ...(waitPercent !== undefined && { waitPercent }),
  };
}
