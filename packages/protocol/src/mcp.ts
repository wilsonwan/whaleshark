import { z } from "zod";
import { boundedText, jsonObject, safeCount } from "./messages.ts";

export const maxMcpServers = 50;
export const maxMcpSwitches = 1000;
export const maxMcpServerBytes = 64 * 1024;
export const maxMcpSecretBytes = 16 * 1024;
export const maxMcpImports = 200;

const clean = (value: string) => !/[\p{Cc}\p{Cs}\p{Zl}\p{Zp}]/u.test(value);
const text = (max: number) => boundedText(max).refine(clean);
const valueText = z.string().refine((value) => clean(value.replaceAll("\t", "")));
export const mcpSecretSchema = valueText
  .min(1)
  .refine((value) => new TextEncoder().encode(value).length <= maxMcpSecretBytes);
const plain = valueText.refine((value) => Array.from(value).length <= 4096);
const name = z
  .string()
  .regex(/^[a-z][a-z0-9_-]{0,31}$/)
  .refine((value) => value !== "whaleshark");
const envName = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,127}$/);
const headerName = z.string().regex(/^[!#$%&'*+.^_`|~A-Za-z0-9-]{1,128}$/);
const id = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
const command = text(1024).refine(
  (value) => value.startsWith("/") || (!value.includes("/") && value !== "." && value !== ".."),
);
const url = text(2048).transform((value, context) => {
  const parsed = URL.parse(value);
  if (
    parsed &&
    !parsed.username &&
    !parsed.password &&
    parsed.href.length <= 2048 &&
    (parsed.protocol === "https:" ||
      (parsed.protocol === "http:" &&
        (parsed.hostname === "localhost" ||
          parsed.hostname === "[::1]" ||
          /^127(\.\d+){3}$/.test(parsed.hostname))))
  ) {
    return parsed.href;
  }
  context.addIssue({ code: "custom", message: "Expected HTTPS or a loopback HTTP address." });
  return z.NEVER;
});

function fields(key: z.ZodString, max: number) {
  return z.custom<Record<string, string>>((value) => {
    if (!jsonObject.safeParse(value).success) return false;
    const entries = Object.entries(value as Record<string, unknown>);
    return (
      entries.length <= max &&
      entries.every(([k, v]) => key.safeParse(k).success && plain.safeParse(v).success)
    );
  });
}

function distinct(values: string[]) {
  return new Set(values).size === values.length;
}

const program = z.object({
  kind: z.literal("command"),
  command,
  args: z.array(text(4096)).max(64),
  env: fields(envName, 64),
});
const http = z.object({
  kind: z.literal("http"),
  url,
  headers: fields(
    headerName.refine((k) => k.toLowerCase() !== "authorization"),
    32,
  ),
  auth: z.enum(["none", "oauth"]),
});

const transport = z
  .discriminatedUnion("kind", [
    program.extend({ secretEnv: z.array(envName).max(32) }),
    http.extend({ secretHeaders: z.array(headerName).max(16) }),
  ])
  .refine((t) =>
    t.kind === "command"
      ? distinct([...Object.keys(t.env), ...t.secretEnv])
      : distinct([...Object.keys(t.headers), ...t.secretHeaders].map((key) => key.toLowerCase())),
  );

export const mcpDefinitionSchema = z.object({ name, enabled: z.boolean(), transport });
export type McpDefinition = z.output<typeof mcpDefinitionSchema>;

const listed = z.discriminatedUnion("kind", [
  program.extend({ secretEnv: z.array(z.object({ name: envName, set: z.boolean() })).max(32) }),
  http.extend({ secretHeaders: z.array(z.object({ name: headerName, set: z.boolean() })).max(16) }),
]);
const preview = z.object({ name, transport: listed });
const server = preview.extend({
  id,
  enabled: z.boolean(),
  createdAt: safeCount(),
  updatedAt: safeCount(),
  status: z.enum(["ok", "needs-secret", "needs-sign-in"]),
});
export type McpServer = z.output<typeof server>;
const switchFields = z.object({
  server: id,
  scope: z.enum(["project", "agent"]),
  id,
  on: z.boolean(),
});
export type McpSwitch = z.output<typeof switchFields>;
export const mcpDirectorySchema = z.object({
  servers: z.array(server).max(maxMcpServers),
  switches: z.array(switchFields).max(maxMcpSwitches),
});

const source = z.object({ agent: id, file: text(255) });
const reason = text(160);
const found = z.union([preview.extend({ ...source.shape, id }), source.extend({ reason })]);
const repoFile = z.union([
  z.object({ file: text(255), servers: z.array(preview) }),
  z.object({ file: text(255), reason }),
]);
const empty = z.object({});
const saved = z.object({ server });
export const mcpMethods = {
  "mcp.add": { params: mcpDefinitionSchema, result: saved },
  "mcp.update": {
    params: mcpDefinitionSchema
      .partial()
      .extend({ id })
      .refine((p) => p.name !== undefined || p.enabled !== undefined || p.transport !== undefined),
    result: saved,
  },
  "mcp.remove": { params: z.object({ id }), result: empty },
  "mcp.setSecret": {
    params: z.discriminatedUnion("kind", [
      z.object({ id, kind: z.literal("env"), name: envName, value: mcpSecretSchema.nullable() }),
      z.object({
        id,
        kind: z.literal("header"),
        name: headerName,
        value: mcpSecretSchema.nullable(),
      }),
    ]),
    result: empty,
  },
  "mcp.setSwitch": { params: switchFields.extend({ on: z.boolean().nullable() }), result: empty },
  "mcp.scanImports": {
    params: empty,
    result: z.object({ found: z.array(found).max(maxMcpImports) }),
  },
  "mcp.importServers": {
    params: z.object({ found: z.array(id).min(1).max(maxMcpImports).refine(distinct) }),
    result: z.object({
      servers: z
        .array(
          z.union([
            z.object({ id, server }),
            z.object({
              id,
              error: z.enum(["conflict", "limit_reached", "not_found", "invalid_params"]),
            }),
          ]),
        )
        .max(maxMcpImports),
    }),
  },
  "mcp.repoFiles": {
    params: z.object({ project: id }),
    result: z.object({ files: z.array(repoFile) }),
  },
};
