import { z } from "zod";
import { hostPathKind } from "./host-paths.ts";
import { boundedText, jsonObject, safeCount } from "./messages.ts";
import { networkPathError } from "./paths.ts";

export const mcpAppsFeature = "mcp-apps";
export const appUri = z
  .string()
  .max(2048)
  .regex(/^ui:\/\/[^\s]+$/u);
export const appToolName = z.string().regex(/^[A-Za-z0-9_.-]{1,128}$/);
const domains = z.array(z.string().max(512)).max(64).optional();
export const appCsp = z.object({ connectDomains: domains, resourceDomains: domains });
export const mcpEditsFeature = "mcp-edits";
export const mcpAgentAddFeature = "mcp-agent-add";
export const mcpCommandStartupFeature = "mcp-command-startup";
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
/** A plain value of an environment variable or header: at most 4096 characters, without line breaks. */
export const plainValueSchema = valueText.refine((value) => Array.from(value).length <= 4096);
const plain = plainValueSchema;
export const mcpNameSchema = z
  .string()
  .regex(/^[a-z][a-z0-9_-]{0,31}$/)
  .refine((value) => value !== "whaleshark");
export const envNameSchema = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,127}$/);
const name = mcpNameSchema;
const envName = envNameSchema;
const headerName = z.string().regex(/^[!#$%&'*+.^_`|~A-Za-z0-9-]{1,128}$/);
const id = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
export const mcpIdSchema = id;
function commandSchema(source: "input" | "stored") {
  return text(1024).superRefine((value, context) => {
    const kind = hostPathKind(value);
    if (kind === "drive" || kind === "posix") return;
    if (source === "input" && value.startsWith("\\\\")) {
      context.addIssue({ code: "custom", message: networkPathError });
      return;
    }
    if (value.includes("/") || value === "." || value === "..")
      context.addIssue({ code: "custom", message: "expected a command name or an absolute path" });
  });
}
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

export const mcpCommandSchema = commandSchema("input");
export const mcpArgumentSchema = text(4096);
const program = z.object({
  kind: z.literal("command"),
  command: commandSchema("stored"),
  args: z.array(mcpArgumentSchema).max(64),
  env: fields(envName, 64),
  startWithSession: z.boolean().optional(),
});
const bytes = (max: number) =>
  text(max).refine((value) => new TextEncoder().encode(value).length <= max);
export const mcpClientIdSchema = bytes(1024);

function secureAddress(max: number) {
  return bytes(max).refine((value) => {
    const parsed = URL.parse(value);
    if (
      !parsed ||
      parsed.protocol !== "https:" ||
      parsed.href.length > max ||
      !/^https:\/\/[^/?#@]+(?:[/?]|$)/iu.test(value) ||
      /[\s\\#]/u.test(value)
    )
      return false;
    try {
      return clean(decodeURIComponent(value)) && distinct([...parsed.searchParams.keys()]);
    } catch (error) {
      if (!(error instanceof URIError)) throw error;
      return false;
    }
  });
}
export const mcpEndpointSchema = secureAddress(2048);
const redirect = z.string().refine((value) => {
  const port = /^http:\/\/127\.0\.0\.1:([1-9][0-9]{0,4})\/mcp\/callback$/.exec(value)?.[1];
  return port !== undefined && Number(port) <= 65535;
}, "Use the loopback MCP callback with a port from 1 to 65535.");
const signInReply = z.object({
  authorizationUrl: secureAddress(16 * 1024),
  issuer: mcpEndpointSchema.refine((value) => !value.includes("?")),
  tokenEndpoint: mcpEndpointSchema,
  confirmClientSecret: z.boolean(),
  issuerExpected: z.boolean().optional(),
});
const http = z.object({
  kind: z.literal("http"),
  url,
  headers: fields(
    headerName.refine((k) => k.toLowerCase() !== "authorization"),
    32,
  ),
  auth: z.enum(["none", "oauth"]),
  clientId: mcpClientIdSchema.optional(),
});

function definitionSchema(command: z.ZodString) {
  const transport = z
    .discriminatedUnion("kind", [
      program.extend({ command, secretEnv: z.array(envName).max(32) }),
      http.extend({ secretHeaders: z.array(headerName).max(16) }),
    ])
    .refine((t) =>
      t.kind === "command"
        ? distinct([...Object.keys(t.env), ...t.secretEnv])
        : distinct([...Object.keys(t.headers), ...t.secretHeaders].map((key) => key.toLowerCase())),
    );

  return z.object({ name, enabled: z.boolean(), transport });
}

export const mcpDefinitionSchema = definitionSchema(program.shape.command);
export type McpDefinition = z.output<typeof mcpDefinitionSchema>;
export const mcpInputSchema = definitionSchema(mcpCommandSchema);

const listed = z.discriminatedUnion("kind", [
  program.extend({ secretEnv: z.array(z.object({ name: envName, set: z.boolean() })).max(32) }),
  http.extend({
    clientSecretSet: z.boolean().optional(),
    secretHeaders: z.array(z.object({ name: headerName, set: z.boolean() })).max(16),
  }),
]);
const preview = z.object({ name, transport: listed });
const server = preview.extend({
  id,
  enabled: z.boolean(),
  createdAt: safeCount(),
  updatedAt: safeCount(),
  status: z.enum(["ok", "needs-secret", "needs-sign-in"]),
});
export const mcpServerSchema = server;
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
  "mcp.add": { params: mcpInputSchema, result: saved },
  "mcp.update": {
    params: mcpInputSchema
      .partial()
      .extend({ id, ifUnchanged: mcpDefinitionSchema.partial().optional() })
      .refine((p) => p.name !== undefined || p.enabled !== undefined || p.transport !== undefined),
    result: saved,
  },
  "mcp.remove": { params: z.object({ id }), result: empty },
  "mcp.setSecret": {
    params: z.discriminatedUnion("kind", [
      z.object({
        id,
        kind: z.literal("oauth"),
        name: z.literal("clientSecret"),
        value: mcpSecretSchema.nullable(),
      }),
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
  "mcp.app": {
    params: z.strictObject({
      session: id,
      app: z.uuid(),
      call: z
        .strictObject({ name: appToolName, arguments: jsonObject, approval: z.uuid().optional() })
        .optional(),
    }),
    result: z.object({
      html: z
        .string()
        .max(512 * 1024)
        .optional(),
      csp: appCsp.optional(),
      input: jsonObject.optional(),
      result: jsonObject.optional(),
      gone: z.literal(true).optional(),
      confirm: z.uuid().optional(),
    }),
  },
  "mcp.repoFiles": {
    params: z.object({ project: id }),
    result: z.object({ files: z.array(repoFile) }),
  },
  "mcp.signInStart": { params: z.object({ server: id, redirect }), result: signInReply },
  "mcp.signInFinish": {
    params: z.object({
      server: id,
      code: bytes(4096),
      state: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
    }),
    result: empty,
  },
  "mcp.signInCancel": { params: z.object({ server: id }), result: empty },
  "mcp.signOut": { params: z.object({ server: id }), result: empty },
};

const rpc = { jsonrpc: z.literal("2.0") };
const request = { ...rpc, id: z.union([z.int(), z.string().min(1).max(128)]) };
export const appRequest = z.object({ ...request, method: z.string() });
const displayMode = z.enum(["inline", "fullscreen", "pip"]);
const emptyParams = z.strictObject({}).optional();
const messageText = z.strictObject({ type: z.literal("text"), text: z.string().min(1).max(8192) });
export const appMessage = z.discriminatedUnion("method", [
  z.strictObject({
    ...rpc,
    method: z.literal("ui/notifications/sandbox-proxy-ready"),
    params: emptyParams,
  }),
  z.strictObject({
    ...request,
    method: z.literal("ui/initialize"),
    params: z.strictObject({
      protocolVersion: z.literal("2026-01-26"),
      appInfo: z.object({ name: z.string().min(1), version: z.string() }),
      appCapabilities: z.object({
        availableDisplayModes: z.array(displayMode).optional(),
        tools: z.object({ listChanged: z.boolean().optional() }).optional(),
        experimental: jsonObject.optional(),
      }),
    }),
  }),
  z.strictObject({
    ...rpc,
    method: z.literal("ui/notifications/initialized"),
    params: emptyParams,
  }),
  z.strictObject({
    ...rpc,
    method: z.literal("ui/notifications/size-changed"),
    params: z.strictObject({
      width: z.number().nonnegative().optional(),
      height: z.number().nonnegative().optional(),
    }),
  }),
  z.strictObject({
    ...request,
    method: z.literal("tools/call"),
    params: z.strictObject({ name: appToolName, arguments: jsonObject.optional() }),
  }),
  z.strictObject({
    ...request,
    method: z.literal("ui/request-display-mode"),
    params: z.strictObject({ mode: displayMode }),
  }),
  z.strictObject({
    ...request,
    method: z.literal("ui/open-link"),
    params: z.strictObject({
      url: z
        .url({ protocol: /^https?$/ })
        .max(2048)
        .refine(
          (value) => URL.canParse(value) && !new URL(value).username && !new URL(value).password,
        ),
    }),
  }),
  z.strictObject({
    ...request,
    method: z.literal("ui/message"),
    params: z.strictObject({
      role: z.literal("user"),
      content: z.union([messageText, z.array(messageText).min(1).max(8)]),
    }),
  }),
]);
