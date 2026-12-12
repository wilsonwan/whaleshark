import {
  jsonObject,
  maxMcpServerBytes,
  mcpDefinitionSchema,
  mcpSecretSchema,
  type McpDefinition,
} from "@whaleshark/protocol";
import { marked } from "./secrets.ts";

export interface Candidate {
  definition: McpDefinition;
  values: Record<string, string>;
}
export type OwnMcpServers = { file: string } & ({ servers: Candidate[] } | { reason: string });

function candidate(name: string, raw: unknown): Candidate {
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
  const definition = mcpDefinitionSchema.parse({ name, enabled: false, transport });
  const values = Object.fromEntries(
    pairs
      .filter(([, value]) => value !== "")
      .map(([key, value]) => [key, mcpSecretSchema.parse(value)]),
  );
  if (Buffer.byteLength(JSON.stringify(definition)) > maxMcpServerBytes)
    throw new Error("Oversized MCP server.");
  return { definition, values };
}

export function parseConfiguration(text: string): Candidate[] {
  const raw = jsonObject.parse(JSON.parse(text));
  if (raw.mcpServers === undefined) return [];
  return Object.entries(jsonObject.parse(raw.mcpServers)).map(([name, entry]) =>
    candidate(name, entry),
  );
}

export function preview({ definition, values }: Candidate) {
  return {
    name: definition.name,
    transport: marked(definition.transport, (key) => Object.hasOwn(values, key)),
  };
}
