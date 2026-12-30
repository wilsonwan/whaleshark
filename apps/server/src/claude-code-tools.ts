import type { SessionClock } from "./timeline.ts";
import type { AdapterTools } from "./adapter.ts";
import type { CanUseTool, Options, Query, McpServerConfig } from "@anthropic-ai/claude-agent-sdk";

const prefix = "mcp__whaleshark__";

export function toolOptions(
  url: string,
  token: string,
): Pick<Options, "mcpServers" | "mcpServersDelivery"> {
  return {
    mcpServersDelivery: "initialize",
    mcpServers: {
      whaleshark: {
        type: "http",
        url,
        headers: { Authorization: `Bearer ${token}` },
        alwaysLoad: true,
        timeout: 24 * 60 * 60 * 1000,
      },
    },
  };
}

export function preAllowed(
  names: readonly string[] | undefined,
  name: string,
  server: Parameters<CanUseTool>[2]["mcpServer"],
): boolean {
  return (
    names !== undefined &&
    server?.name === "whaleshark" &&
    server.source === "dynamic" &&
    name.startsWith(prefix) &&
    names.includes(name.slice(prefix.length))
  );
}

function serverEntries(servers: unknown) {
  if (!Array.isArray(servers)) return [];
  return servers.filter(
    (entry: unknown): entry is Record<string, unknown> =>
      typeof entry === "object" && entry !== null && "name" in entry,
  );
}

export function toolFailure(applied: boolean | undefined, servers: unknown): string | undefined {
  if (applied !== true) return "servers not applied";
  const server = serverEntries(servers).find((entry) => entry.name === "whaleshark");
  if (!server) return "server missing";
  if (server.status === "failed" || server.status === "needs-auth" || server.status === "disabled")
    return server.status;
  if (server.source === "user") return "a server from the user configuration took its place";
  if (server.source !== "dynamic") return "the server did not come from Whaleshark";
  return undefined;
}

// SDK 0.3.358 ends the session before the first prompt if initialize omits this flag,
// although SDKControlInitializeResponse defines absence as not applied.
export function initializationLine(message: unknown, line: string): string {
  if (
    typeof message !== "object" ||
    message === null ||
    !("type" in message) ||
    message.type !== "control_response"
  )
    return line;
  const { response } = message as {
    response?: { subtype?: unknown; response?: Record<string, unknown> };
  };
  const result = response?.response;
  if (
    response?.subtype !== "success" ||
    typeof result?.output_style !== "string" ||
    !Array.isArray(result.models) ||
    result.mcp_servers_applied !== undefined
  )
    return line;
  result.mcp_servers_applied = false;
  try {
    return JSON.stringify(message);
  } catch {
    return line;
  }
}

function normalized(name: string) {
  return name.toLowerCase().replace(/[^a-z0-9_-]/gu, "_");
}

export class ClaudeServers {
  #confirmed = new Set<string>();
  #confirm: (names: readonly string[]) => void;
  #notice: (name: string) => void;
  #cancel?: () => void;

  constructor(confirm: (names: readonly string[]) => void, notice: (name: string) => void) {
    this.#confirm = confirm;
    this.#notice = notice;
  }

  deliver(
    query: Pick<Query, "mcpServerStatus" | "setMcpServers" | "initializationResult">,
    servers: AdapterTools["servers"],
    headers: Record<string, string>,
    clock: SessionClock,
  ) {
    return new Promise<void>((resolve) => {
      const done = () => {
        clock.clearTimeout(timer);
        this.#cancel = undefined;
        resolve();
      };
      this.#cancel = () => {
        this.#confirmed.clear();
        this.#confirm([]);
        done();
      };
      const timer = clock.setTimeout(() => this.cancel(), 10000);
      const send = async () => {
        const init = await query.initializationResult();
        if (!this.#cancel || !init.mcp_servers_applied) return this.cancel();
        const status = await query.mcpServerStatus();
        if (!this.#cancel) return;
        if (
          !Array.isArray(status) ||
          !status.every((item) => typeof item?.name === "string") ||
          toolFailure(true, status)
        )
          return this.cancel();
        const occupied = new Set(status.map((entry) => normalized(entry.name)));
        const extra: Record<string, McpServerConfig> = {};
        for (const { name, url } of servers) {
          const key = normalized(name);
          if (occupied.has(key)) {
            this.#notice(name);
            continue;
          }
          occupied.add(key);
          extra[name] = { type: "http", url, headers };
          this.#confirmed.add(name);
        }
        this.#confirm([...this.#confirmed]);
        if (!this.#confirmed.size) return done();
        const result = await query.setMcpServers(extra);
        if (!this.#cancel) return;
        if (
          !Array.isArray(result.added) ||
          !Array.isArray(result.removed) ||
          !result.errors ||
          typeof result.errors !== "object"
        )
          return this.cancel();
        for (const name of this.#confirmed) {
          if (
            !result.added.includes(name) ||
            result.removed.includes(name) ||
            Object.hasOwn(result.errors, name)
          )
            this.#drop(name);
        }
        done();
      };
      void send().catch(() => this.cancel());
    });
  }

  cancel() {
    this.#cancel?.();
  }

  check(servers: unknown) {
    const entries = serverEntries(servers);
    for (const name of this.#confirmed) {
      const matches = entries.filter(
        (item) => typeof item.name === "string" && normalized(item.name) === normalized(name),
      );
      const entry = matches[0];
      if (
        matches.length !== 1 ||
        entry.name !== name ||
        entry.source !== "dynamic" ||
        (entry.status !== "connected" && entry.status !== "pending")
      )
        this.#drop(name);
    }
  }

  #drop(name: string) {
    this.#confirmed.delete(name);
    this.#confirm([...this.#confirmed]);
    this.#notice(name);
  }
}
