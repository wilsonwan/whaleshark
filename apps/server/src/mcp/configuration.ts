import {
  jsonObject,
  mcpInputSchema,
  mcpSecretSchema,
  type McpDefinition,
} from "@whaleshark/protocol";
import { nativePlatform } from "../host-paths.ts";
import { hostTransport, newServer } from "./list.ts";
import { marked } from "./secrets.ts";

export interface Candidate {
  definition: McpDefinition;
  values: Record<string, string>;
}
type Configuration = { servers: Candidate[] } | { reason: string };
export type OwnMcpServers = { file: string } & Configuration;

function candidate(name: string, raw: unknown, platform: NodeJS.Platform): Candidate {
  const entry = jsonObject.parse(raw);
  const http = entry.type === "http" || entry.type === "streamable-http";
  if (!http && entry.type !== undefined && entry.type !== "stdio")
    throw new Error("Unsupported MCP transport.");
  const fields = http ? entry.headers : entry.env;
  const pairs = fields === undefined ? [] : Object.entries(jsonObject.parse(fields));
  const keys = pairs.map(([key]) => key);
  const transport = http
    ? { kind: "http", url: entry.url, headers: {}, secretHeaders: keys, auth: "none" }
    : {
        kind: "command",
        command: entry.command,
        args: entry.args === undefined ? [] : entry.args,
        env: {},
        secretEnv: keys,
      };
  const definition = mcpInputSchema.parse({ name, enabled: false, transport });
  definition.transport = hostTransport(definition.transport, platform);
  const values = Object.fromEntries(
    pairs
      .filter(([, value]) => value !== "")
      .map(([key, value]) => [key, mcpSecretSchema.parse(value)]),
  );
  newServer(definition);
  return { definition, values };
}

export function parseConfiguration(
  text: string,
  platform: NodeJS.Platform = nativePlatform,
): Configuration {
  const raw = jsonObject.parse(JSON.parse(text));
  if (raw.mcpServers === undefined) return { servers: [] };
  const entries = Object.entries(jsonObject.parse(raw.mcpServers));
  const servers: Candidate[] = [];
  for (const [name, entry] of entries) {
    try {
      servers.push(candidate(name, entry, platform));
    } catch {
      continue;
    }
  }
  if (entries.length && !servers.length)
    return { reason: "No MCP server in this file can be used on this computer." };
  return { servers };
}

export function preview({ definition, values }: Candidate) {
  return {
    name: definition.name,
    transport: marked(definition.transport, (key) => Object.hasOwn(values, key)),
  };
}
