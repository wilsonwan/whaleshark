import {
  maxFrameLength,
  type McpDefinition,
  methods,
  mcpDefinitionSchema,
  type McpServer,
  type Result,
} from "@whaleshark/protocol";
import { definition, fits } from "./definition";

export type Preview = Pick<McpServer, "name" | "transport">;
export type Found = Result<"mcp.scanImports">["found"][number];

export function publicDefinition(entry: Preview, copy: boolean) {
  const value = definition({ ...entry, enabled: false });
  const t = value.transport;
  if (!copy) {
    if (t.kind === "command") {
      t.secretEnv.push(...Object.keys(t.env));
      t.env = {};
    } else {
      t.secretHeaders.push(...Object.keys(t.headers));
      t.headers = {};
    }
  }
  const checked = mcpDefinitionSchema.safeParse(value);
  if (checked.success && fits(checked.data)) return checked.data;
}

export function fitsReply(result: unknown, limit = maxFrameLength) {
  const reply = { type: "reply", id: Number.MAX_SAFE_INTEGER, result };
  return new TextEncoder().encode(JSON.stringify(reply)).length + 1 <= limit;
}

export type RepositoryFile =
  | { file: string; reason: string }
  | { file: string; servers: McpDefinition[] };
export function repositoryFiles(value: unknown) {
  if (!fitsReply(value)) return;
  const result = methods["mcp.repoFiles"].result.safeParse(value);
  if (!result.success) return;
  const files: RepositoryFile[] = [];
  for (const file of result.data.files) {
    if ("reason" in file) {
      files.push(file);
      continue;
    }
    const servers: McpDefinition[] = [];
    for (const entry of file.servers) {
      const def = publicDefinition(entry, false);
      if (!def) return;
      servers.push(def);
    }
    files.push({ file: file.file, servers });
  }
  return files;
}

export function scanned(value: unknown) {
  if (!fitsReply(value)) return;
  const result = methods["mcp.scanImports"].result.safeParse(value);
  if (!result.success) return;
  const ids = new Set<string>();
  for (const item of result.data.found) {
    if ("reason" in item) continue;
    if (ids.has(item.id) || !publicDefinition(item, false)) return;
    ids.add(item.id);
  }
  return result.data.found;
}

export const refusal = "Could not read the preview. It may be too large or unavailable.";
export const problems = {
  conflict: "Name already in use. The existing server was left unchanged.",
  limit_reached: "The destination has reached its server limit.",
  not_found: "Choice expired or unavailable. Scan and review again.",
  invalid_params: "Definition changed or invalid. Scan and review again.",
};
