import {
  maxHubMcpName,
  maxMcpServers,
  mcpDefinitionSchema,
  mcpIdSchema,
} from "@whaleshark/protocol";
import { z } from "zod";
import { maxPayload } from "../tools/relay-buffers.ts";
import { parseExactly } from "./exact-json.ts";

/** The most bytes in one line of the hub: the largest answer with what is around it. */
export const maxReplyBytes = maxPayload + 1024;
const maxFailure = 2000;

const id = z.int().min(0);
const serverSchema = z.object({
  id: mcpIdSchema.max(60),
  name: mcpDefinitionSchema.shape.name.refine((name) => name.length <= maxHubMcpName),
  status: z.string().regex(/^[a-z-]{1,32}$/),
});
export type HubServer = z.output<typeof serverSchema>;

const result = z.custom<Record<string, unknown>>(
  (value) => typeof value === "object" && value !== null && !Array.isArray(value),
);
const replySchema = z.discriminatedUnion("is", [
  z.object({
    is: z.literal("servers"),
    /** Whether a call may carry a `trace`. A hub of an earlier version ends the line on one. */
    traces: z.boolean().optional().catch(undefined),
    apps: z.boolean().optional().catch(undefined),
    servers: z
      .array(serverSchema)
      .max(maxMcpServers)
      .refine((all) =>
        (["id", "name"] as const).every(
          (field) => new Set(all.map((one) => one[field])).size === all.length,
        ),
      ),
  }),
  z.object({ is: z.enum(["tools", "result"]), id, result }),
  z.object({
    is: z.literal("failed"),
    id,
    message: z.string().transform((text) => text.slice(0, maxFailure)),
  }),
]);
export type HubReply = z.output<typeof replySchema>;

/** Undefined for a line that the hub never sends. */
export function readReply(line: Uint8Array): HubReply | undefined {
  try {
    const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(line);
    return replySchema.safeParse(parseExactly(text)).data;
  } catch {
    return undefined;
  }
}
