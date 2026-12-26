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
export const computerUseMethods = { "computer.use": { params: z.object({}), result: use } };
