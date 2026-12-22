import type { AdapterOpenOptions, AdapterTools } from "./adapter.ts";
import { fields, OpenCodeError, type OpenCodeHttp } from "./opencode-http.ts";
import type { SessionClock } from "./timeline.ts";
import { maxNameLength } from "./tools/catalogue.ts";

const server = "whaleshark";
const failed = "OpenCode did not take Whaleshark's tools in this session.";
const lost = "OpenCode dropped Whaleshark's tools in this session.";
const clash = "A server named whaleshark is already configured.";

function overlaps(name: string) {
  const normal = name.replace(/[^a-zA-Z0-9_-]/gu, "_");
  return normal === server || normal.startsWith(server + "_");
}

export function configured(config: unknown) {
  if (!Array.isArray(config)) throw new Error();
  for (const entry of config as unknown[]) {
    if (!fields(entry)) throw new Error();
    if (entry.type === "directory") continue;
    if (entry.type !== "document" || !fields(entry.info)) throw new Error();
    const mcp = entry.info.mcp;
    if (mcp === undefined) continue;
    if (!fields(mcp)) throw new Error();
    if (mcp.servers === undefined) continue;
    if (!fields(mcp.servers)) throw new Error();
    if (Object.keys(mcp.servers).some(overlaps)) return true;
  }
  return false;
}

export function registration(reply: unknown, delivered: boolean) {
  if (!fields(reply) || !Array.isArray(reply.data)) throw new Error();
  let state = "absent";
  for (const row of reply.data as unknown[]) {
    if (!fields(row) || typeof row.name !== "string" || !row.name || row.name.length > 1024)
      throw new Error();
    if (overlaps(row.name) && (!delivered || row.name !== server || state !== "absent"))
      return "clash";
    if (!fields(row.status) || typeof row.status.status !== "string") throw new Error();
    if (row.name === server) {
      if (row.integrationID !== undefined) return "clash";
      state =
        row.status.status === "connected"
          ? "connected"
          : row.status.status === "pending"
            ? "pending"
            : "failed";
    }
  }
  return state;
}

export function toolActions(names: readonly string[]) {
  const actions = new Set<string>();
  for (const name of names) {
    const action = `${server}_${name}`;
    if (
      name.length > maxNameLength ||
      !/^[a-z][a-z0-9_]*$/.test(name) ||
      action.length > 200 ||
      actions.has(action)
    )
      throw new Error();
    actions.add(action);
  }
  return [...actions];
}

export class OpenCodeMcp {
  #grant?: AdapterTools;
  #release?: () => void;
  #open: Pick<AdapterOpenOptions, "log" | "report">;
  #clock: SessionClock;
  #pending?: AbortController;
  #notice?: string;
  #connected = false;
  #actions: string[] = [];

  constructor(
    grant: AdapterTools | undefined,
    open: Pick<AdapterOpenOptions, "log" | "report">,
    clock: SessionClock,
  ) {
    this.#grant = grant;
    this.#release = grant?.release;
    this.#open = open;
    this.#clock = clock;
  }

  get actions() {
    return this.#actions;
  }
  get token() {
    return this.#grant?.token;
  }

  notify() {
    if (!this.#notice) return;
    const text = this.#notice;
    this.#notice = undefined;
    this.#open.report({
      type: "item-added",
      key: "whaleshark-tools",
      content: { kind: "notice", text },
    });
  }

  close() {
    this.#pending?.abort();
    this.#grant = undefined;
    this.#connected = false;
    this.#actions = [];
    this.#release?.();
    this.#release = undefined;
  }

  interrupt() {
    if (this.#pending && this.#grant) this.#fail();
  }

  checkConfiguration(config: unknown) {
    if (!this.#actions.length) return;
    try {
      if (configured(config)) this.#fail();
    } catch {
      this.#fail();
    }
  }

  shutdown() {
    if (this.#connected || this.#pending) this.#fail();
  }

  #fail(conflict = false) {
    if (!this.#grant && !this.#connected) return;
    const text = this.#connected ? lost : conflict ? `${failed} ${clash}` : failed;
    this.close();
    this.#notice = text;
    this.#open.log(text);
  }

  async check(http: OpenCodeHttp) {
    const grant = this.#grant;
    if (!grant && !this.#connected) return;
    const controller = new AbortController();
    this.#pending = controller;
    const { signal } = controller;
    const timeout = this.#clock.setTimeout(() => this.#fail(), 30_000);
    try {
      const before = registration(await http.mcpList(signal), !grant);
      if (!grant) {
        if (before !== "connected") this.#fail();
        return;
      }
      // A cold OpenCode location can return an empty list before loading disabled servers.
      if (before === "clash" || configured(await http.get("/config", undefined, signal)))
        return this.#fail(true);
      const actions = toolActions([...grant.preAllowed, ...(grant.asksPerson ?? [])]);
      signal.throwIfAborted();
      await http.register(grant.url, grant.token, signal);
      for (;;) {
        const state = registration(await http.mcpList(signal), true);
        signal.throwIfAborted();
        if (state === "connected") break;
        if (state !== "pending") return this.#fail(state === "clash");
        await new Promise<void>((resolve) => {
          const finish = () => {
            this.#clock.clearTimeout(timer);
            signal.removeEventListener("abort", finish);
            resolve();
          };
          const timer = this.#clock.setTimeout(finish, 100);
          signal.addEventListener("abort", finish, { once: true });
        });
      }
      this.#actions = actions;
      this.#connected = true;
      this.#grant = undefined;
    } catch (error) {
      this.#fail();
      if (error instanceof OpenCodeError && error.status === 401) throw error;
    } finally {
      this.#clock.clearTimeout(timeout);
      this.#pending = undefined;
    }
  }
}
