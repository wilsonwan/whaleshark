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
const requestId = field.min(1).max(128);
const link = field.max(2048).refine((value) => {
  if (!URL.canParse(value)) return false;
  const url = new URL(value);
  return url.protocol === "https:" && !url.username && !url.password;
});
const release = z.object({
  key,
  version: field.min(1).max(80),
  defaults: z.record(envNameSchema, field).optional(),
});
export const acpRegistryInfo = release
  .pick({ key: true, version: true })
  .extend({ overridden: z.boolean() });
export const acpRegistryEntry = acpCommand.extend({
  ...release.shape,
  description: field.max(512),
  docs: link.optional(),
  source: link.optional(),
  download: z
    .object({
      bytes: z.int().nonnegative().optional(),
      sha256: z
        .string()
        .regex(/^[a-f0-9]{64}$/i)
        .optional(),
    })
    .optional(),
  missing: z.boolean(),
  update: agentIdSchema.optional(),
});
export const acpAuthentication = z.object({
  id: field.min(1).max(1024),
  name: field.min(1).max(128),
});
export const acpOptionsSchema = z
  .array(
    z.object({
      id: acpAuthentication.shape.id,
      value: field.min(1),
    }),
  )
  .max(128)
  .refine(
    (rows) => new Set(rows.map((row) => row.id)).size === rows.length,
    "Choose each ACP option only once",
  );
export type AcpSelection = z.output<typeof acpOptionsSchema>;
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
      z.strictObject({
        action: z.literal("download"),
        key,
        version: release.shape.version,
        update: agentIdSchema.optional(),
        requestId,
      }),
      z.strictObject({ action: z.literal("cancelDownload"), requestId }),
      z.strictObject({
        action: z.literal("setProgram"),
        id: agentIdSchema,
        program: acpCommand.omit({ name: true }).strict().nullable(),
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
