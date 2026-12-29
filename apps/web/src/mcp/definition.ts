import {
  maxMcpServerBytes,
  mcpDefinitionSchema,
  type McpDefinition,
  type McpServer,
} from "@whaleshark/protocol";
import type { Change } from "./source";

export function definition({
  name,
  enabled,
  transport: t,
}: Pick<McpServer, "name" | "enabled" | "transport">): McpDefinition {
  const names = ({ name }: { name: string }) => name;
  if (t.kind === "command")
    return { name, enabled, transport: { ...t, secretEnv: t.secretEnv.map(names) } };
  const { clientSecretSet: _set, secretHeaders, ...http } = t;
  return { name, enabled, transport: { ...http, secretHeaders: secretHeaders.map(names) } };
}

export function origin(address: string) {
  const url = new URL(address);
  return (
    url.protocol +
    "//" +
    url.hostname +
    ":" +
    (url.port || (url.protocol === "https:" ? "443" : "80"))
  );
}

export function withoutStartup(transport: McpDefinition["transport"]) {
  if (transport.kind !== "command") return transport;
  const { startWithSession: _startup, ...program } = transport;
  return program;
}

function comparable(transport: McpDefinition["transport"]) {
  return JSON.stringify(
    transport.kind === "command" && !transport.startWithSession
      ? withoutStartup(transport)
      : transport,
  );
}

export function save(next: McpDefinition, old?: McpServer): Change | undefined {
  if (!old) return { method: "mcp.add", params: next };
  const { name, enabled, transport } = next;
  const before = mcpDefinitionSchema.safeParse(definition(old));
  const changes = {
    ...(name !== old.name && { name }),
    ...(enabled !== old.enabled && { enabled }),
    ...((!before.success || comparable(before.data.transport) !== comparable(transport)) && {
      transport,
    }),
  };
  if (Object.keys(changes).length)
    return { method: "mcp.update", params: { id: old.id, ...changes } };
}

export function fits(def: McpDefinition, old?: McpServer, now = Date.now()) {
  const stored = {
    ...def,
    id: old?.id ?? "0".repeat(36),
    createdAt: old?.createdAt ?? now,
    updatedAt: now,
  };
  return new TextEncoder().encode(JSON.stringify(stored)).length <= maxMcpServerBytes;
}
