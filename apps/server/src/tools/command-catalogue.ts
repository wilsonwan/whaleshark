import { createHash } from "node:crypto";
import type { AgentEnvironment } from "../agent-environment.ts";
import { parseExactly } from "../hub/exact-json.ts";
import type { Command } from "../mcp/command.ts";
import type { McpList } from "../mcp/list.ts";
import { maxMessages, maxPayload, type LinkBuffers } from "./relay-buffers.ts";

const freshnessMs = 15 * 60_000;
const maxEntries = 128;
const maxBytes = 16 * 1024 * 1024;

function digest(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value)).digest("base64url");
}

function orderedEnvironment(env: AgentEnvironment) {
  return Object.entries(env).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
}

function configuration({ command, args, env, secretEnv }: Command) {
  return digest([command, args, orderedEnvironment(env), secretEnv]);
}

interface Revision {
  server: string;
  configuration: string;
}

export interface CatalogueKey {
  revision: Revision;
  context: string;
}

export interface ToolPages {
  generation: number;
  pages: readonly string[];
}

interface Entry extends ToolPages {
  revision: Revision;
  at: number;
  bytes: number;
  initialize: string;
}

export class CommandCatalogues {
  #revisions = new Map<string, Revision>();
  #entries = new Map<string, Entry>();
  #bytes = 0;
  #generation = 0;

  key(
    server: string,
    command: Command,
    folder: string,
    env: AgentEnvironment,
    agent: string,
    initialize: string,
  ): CatalogueKey {
    const signature = configuration(command);
    const previous = this.#revisions.get(server);
    if (previous && previous.configuration !== signature) this.invalidate(server);
    const revision = this.#revisions.get(server) ?? { server, configuration: signature };
    this.#revisions.set(server, revision);
    const { id: _id, ...request } = parseExactly(initialize) as Record<string, unknown>;
    return {
      revision,
      context: digest([server, folder, orderedEnvironment(env), agent, request]),
    };
  }

  has(server: string) {
    for (const entry of this.#entries.values()) if (entry.revision.server === server) return true;
    return false;
  }

  get(key: CatalogueKey, now?: number) {
    const entry = this.#entries.get(key.context);
    if (!entry || entry.revision !== key.revision) return;
    if (now !== undefined && now - entry.at >= freshnessMs) {
      this.#remove(key.context);
      return;
    }
    return entry;
  }

  save(key: CatalogueKey, at: number, initialize: string, pages: readonly string[]) {
    if (this.#revisions.get(key.revision.server) !== key.revision || !pages.length) return;
    const previous = this.get(key, at);
    if (
      previous?.initialize === initialize &&
      pages.length === previous.pages.length &&
      pages.every((page, i) => page === previous.pages[i])
    )
      return previous;
    const bytes = pages.reduce(
      (total, page) => total + Buffer.byteLength(page),
      Buffer.byteLength(initialize),
    );
    if (bytes > maxPayload) return;
    this.#remove(key.context);
    while (this.#entries.size >= maxEntries || this.#bytes + bytes > maxBytes)
      this.#remove(this.#entries.keys().next().value!);
    const entry = {
      generation: ++this.#generation,
      revision: key.revision,
      at,
      bytes,
      initialize,
      pages,
    };
    this.#entries.set(key.context, entry);
    this.#bytes += bytes;
    return entry;
  }

  #remove(context: string) {
    const entry = this.#entries.get(context);
    if (entry) this.#bytes -= entry.bytes;
    this.#entries.delete(context);
  }

  toolsChanged(key: CatalogueKey): CatalogueKey {
    const { server, configuration } = key.revision;
    if (this.#revisions.get(server)?.configuration !== configuration) return key;
    this.invalidate(server);
    const revision = { server, configuration };
    this.#revisions.set(server, revision);
    return { ...key, revision };
  }

  invalidate(server: string) {
    this.#revisions.delete(server);
    for (const [key, entry] of this.#entries)
      if (entry.revision.server === server) this.#remove(key);
  }

  clear() {
    this.#revisions.clear();
    this.#entries.clear();
    this.#bytes = 0;
  }

  refresh(list: McpList, credential?: string) {
    for (const [id, revision] of this.#revisions) {
      const next = list.transport(id);
      if (
        id === credential ||
        next?.kind !== "command" ||
        configuration(next) !== revision.configuration
      )
        this.invalidate(id);
    }
  }
}

export function negotiation(text: string) {
  const { result } = parseExactly(text) as { result: Record<string, unknown> };
  const { protocolVersion, capabilities, serverInfo, instructions } = result;
  return JSON.stringify({ protocolVersion, capabilities, serverInfo, instructions });
}

export class ToolDiscovery {
  readonly pages: string[] = [];
  #cursors = new Set<string>();
  #names = new Set<string>();
  #release: (() => void)[] = [];

  append(text: string, buffers: LinkBuffers) {
    const { result } = parseExactly(text) as {
      result: { tools: { name: string }[]; nextCursor?: string };
    };
    const { tools, nextCursor } = result;
    if (this.pages.length >= maxMessages) return false;
    for (const tool of tools) {
      if (this.#names.has(tool.name)) return false;
      this.#names.add(tool.name);
    }
    if (nextCursor !== undefined) {
      if (this.#cursors.has(nextCursor)) return false;
      this.#cursors.add(nextCursor);
    }
    const release = buffers.hold(Buffer.byteLength(text), false);
    if (!release) return false;
    this.#release.push(release);
    this.pages.push(JSON.stringify(tools));
    return true;
  }

  release() {
    for (const release of this.#release.splice(0)) release();
  }
}
