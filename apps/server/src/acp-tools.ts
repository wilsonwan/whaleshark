import { randomBytes } from "node:crypto";
import type { McpServer } from "@agentclientprotocol/sdk";
import { maxMcpServers, type PermissionMode } from "@whaleshark/protocol";
import { letsThrough, type AdapterTools } from "./adapter.ts";
import type { AcpHooks } from "./acp-hooks.ts";

const baseName = "whaleshark";
const unavailable = "The agent could not take Whaleshark’s tools.";
const omitted = "Some MCP servers could not be passed to the agent.";
const normal = (name: string) => name.toLowerCase().replace(/[-_]/gu, "");

function selection(hooks: AcpHooks, grant: AdapterTools, own: string) {
  const { url, servers } = grant;
  const port = /^http:\/\/127\.0\.0\.1:([1-9][0-9]{0,4})\/mcp$/u.exec(url)?.[1];
  if (!port || Number(port) > 65535 || hooks.serverAvailable?.(own) === false) return;
  if (!hooks.relayedServers || servers.length > maxMcpServers) return [];
  const used = new Set<string>();
  const clashes = new Set<string>();
  for (const { name } of servers) {
    if (name.length > 32) continue;
    const key = normal(name);
    if (key === own) return;
    if (used.has(key)) clashes.add(key);
    used.add(key);
  }
  const prefix = url + "/s/";
  return servers.filter(
    (entry) =>
      /^[a-z][a-z0-9_-]{0,31}$/u.test(entry.name) &&
      !clashes.has(normal(entry.name)) &&
      entry.url.length <= 2048 &&
      entry.url.startsWith(prefix) &&
      /^[a-zA-Z0-9_-]+$/u.test(entry.url.slice(prefix.length)) &&
      hooks.serverAvailable?.(entry.name) !== false,
  );
}

export class AcpTools {
  #grant?: AdapterTools;
  readonly #name: string;
  readonly #hooks: AcpHooks;
  readonly #warn: (text: string) => void;
  constructor(hooks: AcpHooks, grant: AdapterTools | undefined, warn: (text: string) => void) {
    this.#name =
      grant && hooks.uniqueServerName ? baseName + randomBytes(10).toString("hex") : baseName;
    this.#grant = grant;
    this.#hooks = hooks;
    this.#warn = warn;
  }

  get args() {
    return this.#grant && this.#hooks.tools ? (this.#hooks.toolArgs ?? []) : [];
  }

  activate(verified: boolean) {
    if (this.#grant?.activate && (!verified || !this.#grant.activate())) this.release(true);
  }

  servers(http: boolean, pending = false): McpServer[] {
    const grant = this.#grant;
    if (!grant) return [];
    const relays =
      http &&
      (!pending || grant.activate) &&
      this.#hooks.tools &&
      /^[a-zA-Z0-9_-]{43}$/u.test(grant.token)
        ? selection(this.#hooks, grant, this.#name)
        : undefined;
    if (!relays) {
      this.release(true);
      return [];
    }
    if (this.#hooks.listToolsOnce) grant.listToolsOnce?.();
    grant.confirmServers?.(relays.map((server) => server.name));
    if (relays.length !== grant.servers.length) this.#warn(omitted);
    return [{ name: this.#name, url: grant.url }, ...relays].map(({ name, url }) => ({
      name,
      url,
      type: "http",
      headers: [{ name: "Authorization", value: "Bearer " + grant.token }],
    }));
  }

  allows(call: Readonly<Record<string, unknown>>, mode: PermissionMode) {
    const grant = this.#grant;
    if (!grant || !this.#hooks.mcpTool) return false;
    try {
      const origin = this.#hooks.mcpTool(call);
      return (
        origin?.server === this.#name &&
        /^[a-z][a-z0-9_]{0,39}$/u.test(origin.tool) &&
        (grant.preAllowed.includes(origin.tool) ||
          (letsThrough(mode) && !!grant.asksPerson?.includes(origin.tool)))
      );
    } catch {
      return false;
    }
  }

  release(failed = false) {
    const grant = this.#grant;
    if (!grant) return;
    this.#grant = undefined;
    grant.confirmServers?.([]);
    grant.release?.();
    if (failed) this.#warn(unavailable);
  }
}
