import { createHash, randomUUID } from "node:crypto";
import { errorCode, maxMcpImports, type Result } from "@whaleshark/protocol";
import type { AgentAdapter } from "../adapter.ts";
import { MethodError } from "../method-error.ts";
import { preview, type Candidate, type OwnMcpServers } from "./configuration.ts";
import type { McpList } from "./list.ts";

interface Choice {
  adapter: AgentAdapter;
  name: string;
  fingerprint: string;
  expires: number;
}

function fingerprint(file: string, entry: Candidate) {
  return createHash("sha256")
    .update(JSON.stringify([file, entry.definition]))
    .digest("hex");
}

export class Imports {
  #choices = new Map<string, Choice>();
  #home: string;
  #platform: NodeJS.Platform | undefined;
  #adapters: readonly AgentAdapter[];
  #now: () => number;

  constructor(
    home: string,
    adapters: readonly AgentAdapter[],
    now: () => number,
    platform?: NodeJS.Platform,
  ) {
    this.#home = home;
    this.#platform = platform;
    this.#adapters = adapters;
    this.#now = now;
  }

  async scan(): Promise<Result<"mcp.scanImports">> {
    const found: Result<"mcp.scanImports">["found"] = [];
    for (const adapter of this.#adapters) {
      if (!adapter.ownMcpServers) continue;
      const result = await adapter.ownMcpServers(this.#home, this.#platform);
      const source = { agent: adapter.id, file: result.file };
      if ("reason" in result) found.push({ ...source, reason: result.reason });
      else {
        for (const entry of result.servers) {
          const id = randomUUID();
          const expires = this.#now() + 10 * 60 * 1000;
          this.#choices.set(id, {
            adapter,
            name: entry.definition.name,
            fingerprint: fingerprint(result.file, entry),
            expires,
          });
          if (this.#choices.size > maxMcpImports)
            this.#choices.delete(this.#choices.keys().next().value!);
          found.push({ id, ...source, ...preview(entry) });
          if (found.length === maxMcpImports) break;
        }
      }
      if (found.length === maxMcpImports) break;
    }
    return { found };
  }

  async import(ids: string[], list: McpList): Promise<Result<"mcp.importServers">> {
    const sources = new Map<AgentAdapter, OwnMcpServers>();
    const choices = ids.map((id) => this.#choices.get(id));
    for (const choice of choices) {
      if (!choice || choice.expires <= this.#now() || sources.has(choice.adapter)) continue;
      sources.set(choice.adapter, await choice.adapter.ownMcpServers!(this.#home, this.#platform));
    }
    const servers: Result<"mcp.importServers">["servers"] = [];
    try {
      for (const [index, id] of ids.entries()) {
        const choice = choices[index];
        const source = choice && sources.get(choice.adapter);
        if (!choice || !source || choice.expires <= this.#now()) {
          servers.push({ id, error: "not_found" });
          continue;
        }
        const entry =
          "servers" in source &&
          source.servers.find((item) => item.definition.name === choice.name);
        if (!entry || fingerprint(source.file, entry) !== choice.fingerprint) {
          servers.push({ id, error: "invalid_params" });
          continue;
        }
        try {
          servers.push({ id, server: list.insert(entry.definition, entry.values) });
        } catch (error) {
          if (!(error instanceof MethodError)) throw error;
          const code = error.code;
          if (
            code !== errorCode.conflict &&
            code !== errorCode.limitReached &&
            code !== errorCode.invalidParams
          )
            throw error;
          servers.push({ id, error: code });
        }
      }
    } finally {
      list.refresh();
    }
    return { servers };
  }
}
