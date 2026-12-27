import { z } from "zod";
import { agentIdSchema } from "./agent-identity.ts";
import { envNameSchema, mcpSecretSchema } from "./mcp.ts";

const field = z
  .string()
  .max(4096)
  .regex(/^[^\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]*$/u);
export const acpCommand = z.object({
  name: field.trim().min(1).max(128),
  command: field.min(1),
  args: z.array(field).max(64),
});
const key = field.regex(/^[a-z0-9][a-z0-9._-]{0,95}$/);
const release = z.object({
  key,
  version: field.min(1).max(80),
  defaults: z.record(envNameSchema, field).optional(),
});
export const acpRegistryEntry = acpCommand.extend({
  ...release.shape,
  description: field.max(512),
  missing: z.boolean(),
  update: agentIdSchema.optional(),
});
export const acpAuthentication = z.object({
  id: field.min(1).max(1024),
  name: field.min(1).max(128),
});
export const customAcpMethods = {
  "agents.acp": {
    params: z.discriminatedUnion("action", [
      z.object({ action: z.literal("registry") }),
      acpCommand.extend({
        action: z.literal("add"),
        env: z
          .record(envNameSchema, mcpSecretSchema)
          .refine((env) => Object.keys(env).length <= 32),
      }),
      release.extend({
        action: z.literal("install"),
        update: agentIdSchema.optional(),
        command: field,
        args: acpCommand.shape.args,
      }),
      z.object({ action: z.literal("remove"), id: agentIdSchema }),
      z.object({
        action: z.literal("signIn"),
        id: agentIdSchema,
        method: acpAuthentication.shape.id,
      }),
    ]),
    result: z.object({
      id: agentIdSchema.optional(),
      entries: z.array(acpRegistryEntry).max(512).optional(),
      cached: z.boolean().optional(),
    }),
  },
};
export type AcpEntry = z.output<typeof acpRegistryEntry>;
export type AcpChange = z.output<(typeof customAcpMethods)["agents.acp"]["params"]>;
export type AcpResult = z.output<(typeof customAcpMethods)["agents.acp"]["result"]>;
