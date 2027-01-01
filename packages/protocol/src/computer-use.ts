import { z } from "zod";
import { entityIdSchema } from "./directory.ts";
import { safeCount } from "./messages.ts";

export const computerUseFeature = "computer-use";
const percent = z.int().min(0).max(100).optional();
const share = z.object({ processor: percent, bytes: safeCount().optional() });
const use = z.object({
  processor: percent,
  memory: percent,
  disk: percent,
  lowDisk: z.boolean(),
  lowMemory: z.boolean(),
  sessions: z.array(share.extend({ session: entityIdSchema })).max(8),
  other: share,
});
export type ComputerUse = z.output<typeof use>;
export const computerProcessesFeature = "computer-processes";
const program = z.object({
  id: z.string().min(1),
  parent: z.string().optional(),
  pid: z.int().positive(),
  name: z.string().min(1).max(80),
  kind: z.enum(["server", "agent", "terminal", "child", "monitor"]),
  session: entityIdSchema.optional(),
  processor: safeCount().optional(),
  cpuMs: safeCount().optional(),
  bytes: safeCount().optional(),
  readBytes: safeCount().optional(),
  writtenBytes: safeCount().optional(),
  stopToken: z.string().min(1).optional(),
});
const processes = z.object({
  sampledAt: safeCount(),
  speedLimit: safeCount().optional(),
  processes: z.array(program),
});
export type ComputerProcesses = z.output<typeof processes>;
export type ComputerProcess = z.output<typeof program>;
export const computerUseMethods = {
  "computer.use": { params: z.object({}), result: use },
  "computer.processes": { params: z.strictObject({}), result: processes },
  "computer.stopProcess": {
    params: z.strictObject({
      session: entityIdSchema,
      stopToken: z.string().min(1).max(128),
      action: z.enum(["interrupt", "force"]),
    }),
    result: z.object({}),
  },
};
