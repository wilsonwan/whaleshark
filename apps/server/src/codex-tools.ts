import { maxMcpServers } from "@whaleshark/protocol";
import { CodexOutput } from "./codex-output.ts";
import type { AdapterTools } from "./adapter.ts";
import { requestTimeoutMs } from "./codex-models.ts";
import { threadIdPattern } from "./codex-requests.ts";
import { isFields, maxPendingRequests, type CodexRpc, type Fields } from "./codex-rpc.ts";
import type { SessionClock } from "./timeline.ts";

const own = "whaleshark";
export const toolsUnavailable = "Codex could not load Whaleshark's tools for this session.";
const clash =
  "Codex already has a server named whaleshark. Whaleshark's tools are unavailable for this session.";

function normal(name: string) {
  return name
    .normalize("NFKC")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_]/gu, "_");
}

function serverNames(result: unknown) {
  if (!isFields(result) || !isFields(result.config) || !Array.isArray(result.layers)) return;
  const names = new Set<string>();
  function servers(config: unknown) {
    if (!isFields(config)) return false;
    if (!("mcp_servers" in config)) return true;
    if (!isFields(config.mcp_servers)) return false;
    for (const [name, server] of Object.entries(config.mcp_servers)) {
      if (!isFields(server)) return false;
      names.add(normal(name));
    }
    return true;
  }
  function collect(config: unknown) {
    if (!isFields(config) || !servers(config)) return false;
    const plugins = config.plugins;
    return plugins == null || (isFields(plugins) && Object.values(plugins).every(servers));
  }
  if (!collect(result.config)) return;
  for (const layer of result.layers) {
    if (!isFields(layer) || !collect(layer.config)) return;
  }
  return names;
}

type Status = "ready" | "failed" | "starting";
function statusOf(entry: Fields, url: string, listed: boolean): Status {
  if (
    (entry.httpUrl !== undefined && entry.httpUrl !== url) ||
    entry.authStatus === "notLoggedIn" ||
    entry.failureReason === "reauthenticationRequired"
  )
    return "failed";
  const state = listed ? entry.runtimeStatus : entry.status;
  if (state === (listed ? "connected" : "ready")) return "ready";
  return state === "starting" || state === "notStarted" ? "starting" : "failed";
}

interface Offered {
  url: string;
  latest?: { thread: string; status: Status };
}

export class CodexTools {
  output?: CodexOutput;
  #grant?: AdapterTools;
  #release?: () => void;
  #confirm?: AdapterTools["confirmServers"];
  #warn: (text: string) => void;
  #servers = new Map<string, Offered>();
  #thread?: string;
  #settle?: () => void;
  #state: "checking" | "offered" | "ready" | "ended" = "checking";

  constructor(grant: AdapterTools, warn: (text: string) => void) {
    this.#grant = grant;
    this.#release = grant.release;
    this.#confirm = grant.confirmServers;
    this.#warn = warn;
  }

  get pending() {
    return this.#state === "checking" || this.#state === "offered";
  }

  async config(rpc: CodexRpc, cwd: string) {
    const result = await rpc
      .request("config/read", { cwd, includeLayers: true }, requestTimeoutMs)
      .catch(() => undefined);
    const grant = this.#grant;
    this.#grant = undefined;
    if (!grant) return;
    const names = serverNames(result);
    if (!names || names.has(own)) {
      this.fail(names ? clash : toolsUnavailable);
      return;
    }
    this.output = new CodexOutput(grant.token);
    const http_headers = { Authorization: "Bearer " + grant.token };
    const whaleshark = {
      url: grant.url,
      http_headers,
      tool_timeout_sec: 86400,
      startup_timeout_sec: 30,
      tools: Object.fromEntries(
        grant.preAllowed.map((name) => [name, { approval_mode: "approve" }]),
      ),
    };
    this.#servers.set(own, { url: grant.url });
    names.add(own);
    const extra: Record<string, Fields> = {};
    for (const { name, url } of grant.servers.slice(0, maxMcpServers)) {
      const key = normal(name);
      if (names.has(key)) {
        this.#warn(`Codex already has a server named ${name}. Whaleshark skipped that server.`);
        continue;
      }
      names.add(key);
      this.#servers.set(name, { url });
      extra[name] = { url, http_headers };
    }
    this.#state = "offered";
    this.#confirm?.(Object.keys(extra));
    return { mcp_servers: { whaleshark, ...extra } };
  }

  notification(params: unknown) {
    if (
      !isFields(params) ||
      typeof params.name !== "string" ||
      params.environmentId != null ||
      typeof params.threadId !== "string" ||
      !threadIdPattern.test(params.threadId) ||
      (this.#thread && params.threadId !== this.#thread)
    )
      return;
    const entry = this.#servers.get(params.name);
    if (!entry) return;
    const status = statusOf(params, entry.url, false);
    if (status === "starting" && this.#state === "ready") return;
    entry.latest = { thread: structuredClone(params.threadId), status };
    if (this.#thread) this.#update(params.name, status);
  }

  #update(name: string, status: Status) {
    if (!this.#servers.has(name)) return;
    if (status === "failed") {
      if (name === own) return this.fail();
      this.#servers.delete(name);
      this.#confirm?.([...this.#servers.keys()].filter((key) => key !== own));
      this.#warn(`Codex could not load the ${name} server for this session.`);
    }
    if (Array.from(this.#servers.values()).every((entry) => entry.latest?.status === "ready")) {
      this.#state = "ready";
      this.#settle?.();
    }
  }

  async check(thread: string, rpc: CodexRpc, clock: SessionClock) {
    if (this.#state !== "offered") return;
    this.#thread = thread;
    for (const entry of this.#servers.values())
      if (entry.latest?.thread !== thread) entry.latest = undefined;
    for (const [name, entry] of this.#servers)
      this.#update(name, entry.latest?.status ?? "starting");
    if (!this.pending) return;
    const deadline = clock.now() + requestTimeoutMs;
    const wait = new Promise<void>((resolve) => {
      this.#settle = resolve;
    });
    const timer = clock.setTimeout(() => {
      for (const [name, entry] of this.#servers)
        if (entry.latest?.status !== "ready") this.#update(name, "failed");
    }, requestTimeoutMs);
    const queue = this.#servers.entries();
    const read = async () => {
      for (const [name, entry] of queue) {
        if (!this.pending || clock.now() >= deadline) return;
        const latest = entry.latest;
        if (latest?.status === "ready") continue;
        const result = await rpc
          .request(
            "mcpServerStatus/list",
            { threadId: thread, serverName: name, detail: "toolsAndAuthOnly" },
            deadline - clock.now(),
          )
          .catch(() => undefined);
        if (!this.#servers.has(name)) continue;
        const listed =
          isFields(result) && Array.isArray(result.data)
            ? result.data.find(
                (s: unknown) =>
                  isFields(s) &&
                  s.name === name &&
                  s.environmentId == null &&
                  (s.threadId === undefined || s.threadId === thread),
              )
            : undefined;
        if (isFields(listed) && listed.httpUrl !== undefined && listed.httpUrl !== entry.url) {
          this.#update(name, "failed");
          continue;
        }
        if (!this.pending || entry.latest !== latest) continue;
        const status = isFields(listed) ? statusOf(listed, entry.url, true) : "failed";
        entry.latest = { thread, status };
        this.#update(name, status);
      }
    };
    for (let i = 0; i < maxPendingRequests / 2; i++) void read();
    await wait;
    clock.clearTimeout(timer);
    this.#settle = undefined;
  }

  fail(message = toolsUnavailable) {
    if (this.#state === "ended") return;
    this.end();
    this.#release?.();
    this.#warn(message);
  }

  end() {
    if (this.#state === "ended") return;
    this.#grant = undefined;
    this.#state = "ended";
    this.#servers.clear();
    this.#confirm?.([]);
    this.#settle?.();
  }
}
