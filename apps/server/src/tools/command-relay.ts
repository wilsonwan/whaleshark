import type { IncomingMessage, ServerResponse } from "node:http";
import { isDeepStrictEqual } from "node:util";
import { minSecretLength, type McpDefinition } from "@whaleshark/protocol";
import type { GivenSecrets } from "../given-secrets.ts";
import type { AgentEnvironment } from "../agent-environment.ts";
import type { AgentProcessRecorder } from "../agent-records.ts";
import { commandEnvironment, startCommand } from "../mcp/command.ts";
import { shortCredential } from "../mcp/secrets.ts";
import type { McpList } from "../mcp/list.ts";
import type { SessionClock } from "../timeline.ts";
import type { Grant } from "./tokens.ts";
import type { HttpOptions } from "./http-transport.ts";
import { RelayBudget, maxMcpSessionsPerToken } from "./relay-buffers.ts";
import { RelayLink, refuse, startMs } from "./relay-link.ts";
import type { decodeMessage } from "./relay-message.ts";

export interface RelaySession {
  project: string;
  agent: string;
  env: AgentEnvironment;
  secrets: GivenSecrets;
}

export interface RelayOptions {
  list: McpList;
  resolve?: HttpOptions["resolve"];
  folder: (session: string) => Promise<{ path: string }>;
  trusted: (project: string) => boolean;
  notice: (session: string, text: string) => void;
  processes: AgentProcessRecorder;
  log: (line: string) => void;
  clock: SessionClock;
}

interface Route {
  id: string;
  name: string;
  transport: McpDefinition["transport"];
  listener: URL;
  session: string;
  context: RelaySession;
  routes: Map<string, Route>;
  confirmed: boolean;
  notified: boolean;
  reading: AbortController;
  links: Set<RelayLink>;
}

export const perSession = 16;
export const perMachine = 64;

export class CommandRelay {
  readonly budget = new RelayBudget();
  #options: RelayOptions;
  #grants = new Map<Grant, Map<string, Route>>();
  #groups = new Map<string, Map<string, Promise<void>>>();
  #count = 0;
  #slots: HttpOptions["slots"];

  constructor(options: RelayOptions) {
    this.#options = options;
    this.#slots = options.list.oauth.http.slots;
    options.list.oauth.http.resolve = options.resolve;
    options.list.changed = (credential) => this.#refresh(credential);
  }

  offer(grant: Grant, context: RelaySession, url: string) {
    const routes = new Map<string, Route>();
    this.#grants.set(grant, routes);
    const servers = this.#options.list.enabled(context.project, context.agent).flatMap((server) => {
      if (this.#options.list.hasShortCredential(server.id)) {
        this.#shortNotice(grant.session, server.name);
        return [];
      }
      routes.set(server.id, {
        ...server,
        context,
        listener: new URL(url),
        links: new Set(),
        routes,
        session: grant.session,
        confirmed: false,
        notified: false,
        reading: new AbortController(),
      });
      return { name: server.name, url: url + "/s/" + server.id };
    });
    return {
      servers,
      confirmServers: (names: readonly string[]) => {
        for (const route of routes.values()) {
          if (names.includes(route.name)) route.confirmed = true;
          else this.#withdraw(route);
        }
      },
    };
  }

  #shortNotice(session: string, name: string) {
    this.#options.notice(
      session,
      "The MCP server " +
        name +
        " needs credentials of at least " +
        minSecretLength +
        " characters.",
    );
  }

  #untrusted(route: Route) {
    const message = "The MCP server " + route.name + " runs only in trusted projects.";
    if (!route.notified) {
      route.notified = true;
      this.#options.notice(route.session, message);
    }
    this.#options.log(
      "Refused MCP work for " +
        route.id +
        " in session " +
        route.session +
        ": project is not trusted",
    );
    return message;
  }

  #withdraw(route: Route) {
    route.routes.delete(route.id);
    route.reading.abort();
    for (const link of route.links) link.close();
  }

  #refresh(credential?: string) {
    for (const routes of this.#grants.values()) {
      const first = routes.values().next().value;
      if (!first) continue;
      const { project, agent } = first.context;
      const enabled = this.#options.list.enabled(project, agent);
      for (const route of routes.values()) {
        const next = enabled.find((server) => server.id === route.id);
        if (!next || !isDeepStrictEqual(next.transport, route.transport)) this.#withdraw(route);
        else if (credential === route.id) {
          if (this.#options.list.hasShortCredential(route.id)) {
            this.#withdraw(route);
            this.#shortNotice(route.session, route.name);
            continue;
          }
          route.reading.abort();
          route.reading = new AbortController();
          for (const link of route.links) link.close();
        } else if (
          route.transport.kind === "http" &&
          route.transport.auth === "oauth" &&
          route.links.size
        ) {
          const token = this.#options.list.oauth.current(route.id, route.transport);
          for (const link of route.links) {
            if (!token) link.close();
            else link.bearer(token.access);
          }
        }
      }
    }
  }

  trustChanged(project: string) {
    for (const routes of this.#grants.values()) {
      for (const route of routes.values()) {
        if (route.context.project !== project || route.transport.kind !== "command") continue;
        route.reading.abort();
        route.reading = new AbortController();
        if (!this.#options.trusted(project))
          for (const link of route.links)
            link.close(link.starting ? this.#untrusted(route) : undefined);
      }
    }
  }

  revoke(grant: Grant) {
    const routes = this.#grants.get(grant);
    if (!routes) return;
    this.#grants.delete(grant);
    for (const route of routes.values()) this.#withdraw(route);
  }

  stop() {
    for (const grant of this.#grants.keys()) this.revoke(grant);
    return Promise.all([...this.#groups.values()].flatMap((groups) => [...groups.values()]));
  }

  find(grant: Grant, id: string) {
    const route = this.#grants.get(grant)?.get(id);
    return route?.confirmed ? route : undefined;
  }

  handle(
    route: Route,
    req: IncomingMessage,
    res: ServerResponse,
    body: ReturnType<typeof decodeMessage>,
    since: number,
    existing?: RelayLink,
  ) {
    const version = req.headers["mcp-protocol-version"];
    if (Array.isArray(version)) return res.writeHead(400).end();
    const accept = req.headers.accept
      ?.split(",")
      .map((item) => item.split(";")[0]?.trim().toLowerCase());
    const method = req.method!;
    if (
      method !== "DELETE" &&
      (!accept?.includes("text/event-stream") ||
        (method === "POST" && !accept.includes("application/json")))
    )
      return res.writeHead(406).end();
    const { clock, trusted, log } = this.#options;
    const elapsed = clock.now() - since;
    if (req.headers["mcp-session-id"] !== undefined)
      return existing?.handle(res, method, version, body, elapsed);
    if (!body || body.message.kind !== "request" || body.message.method !== "initialize")
      return res.writeHead(400).end();
    const { id } = body.message;
    const { session, name, context } = route;
    const refused = (limit: string) =>
      log("Refused MCP work for " + route.id + " in session " + session + ": " + limit);
    const transport = route.transport;
    if (transport.kind === "http") {
      const { list, resolve } = this.#options;
      const credentials = list.values(route.id);
      if (!credentials) return refuse(res, id, "The MCP server " + name + " needs a secret.");
      const short = () => {
        this.#shortNotice(session, name);
        this.#withdraw(route);
      };
      if (Object.values(credentials).some(shortCredential)) {
        short();
        return refuse(res, id, "The MCP server connection ended.");
      }
      const oauth = transport.auth === "oauth" ? list.oauth : undefined;
      const token = oauth?.available(route.id, transport, true);
      if (oauth && !token) return refuse(res, id, "Sign in to " + name + " in Whaleshark.");
      if (this.#slots.full) return res.writeHead(503).end();
      if (route.links.size >= maxMcpSessionsPerToken) {
        const oldest = [...route.links].find((link) => !link.starting);
        if (!oldest) return res.writeHead(503).end();
        oldest.close();
      }
      const link: RelayLink = new RelayLink({
        clock,
        budget: this.budget,
        secrets: context.secrets,
        name,
        refused,
        established: () => {
          route.links.delete(link);
          route.links.add(link);
        },
        ended: () => route.links.delete(link),
        http: {
          transport,
          ...(oauth &&
            token && {
              oauth: {
                before: () => oauth.before(route.id, transport),
                current: () => oauth.current(route.id, transport),
                response: (generation: string, status: number) =>
                  oauth.response(route.id, transport, generation, status),
              },
            }),
          listener: route.listener,
          slots: this.#slots,
          resolve,
          credentials,
          route: route.reading.signal,
          current: () => {
            const values = list.values(route.id);
            if (values && Object.values(values).some(shortCredential)) short();
            return isDeepStrictEqual(values, credentials);
          },
          status: (code) =>
            log("MCP server " + route.id + " in session " + session + ": HTTP " + code),
        },
      });
      if (token) link.bearer(token.access);
      route.links.add(link);
      link.handle(res, method, version, body, elapsed);
      return;
    }
    const active = route.links.values().next().value;
    if (!trusted(context.project)) return refuse(res, id, this.#untrusted(route));
    if (active?.starting) {
      refused("one start per address");
      return refuse(res, id, "The MCP server is already starting.");
    }
    const groups = this.#groups.get(session) ?? new Map<string, Promise<void>>();
    const previous = groups.get(route.id);
    if (!previous && (this.#count >= perMachine || groups.size >= perSession)) {
      refused("16 groups per session or 64 per machine");
      return refuse(res, id, "Too many MCP servers are running");
    }
    active?.close();
    let resolve!: () => void;
    const done = new Promise<void>((finish) => {
      resolve = finish;
    });
    groups.set(route.id, done);
    this.#groups.set(session, groups);
    if (!previous) this.#count++;
    let child: ReturnType<typeof startCommand>;
    const link = new RelayLink({
      clock,
      budget: this.budget,
      secrets: context.secrets,
      name,
      refused,
      ended: () => {
        route.links.delete(link);
        route.reading.abort();
        route.reading = new AbortController();
        void Promise.all([previous, child?.stop()]).then(() => {
          if (groups.get(route.id) === done) {
            groups.delete(route.id);
            this.#count--;
            if (!groups.size) this.#groups.delete(session);
          }
          resolve();
        });
      },
    });
    route.links.add(link);
    link.handle(res, method, version, body, elapsed);
    const missing = "The MCP server " + name + " could not be started: its command was not found.";
    const start = async () => {
      await previous;
      if (link.closed) return;
      const { path } = await this.#options.folder(session);
      if (link.closed) return;
      const secrets = this.#options.list.values(route.id);
      if (!secrets) return link.close("The MCP server " + name + " needs a secret.");
      if (Object.values(secrets).some(shortCredential)) {
        this.#shortNotice(session, name);
        this.#withdraw(route);
        return;
      }
      const env = commandEnvironment(context.env, transport, secrets);
      if (link.closed) return;
      if (!trusted(context.project)) return link.close(this.#untrusted(route));
      if (clock.now() - since >= startMs)
        return link.close("The MCP server " + name + " did not start within 30 seconds.");
      child = startCommand({
        command: transport,
        env,
        folder: path,
        server: route.id,
        session,
        log,
        processes: this.#options.processes,
        output: (chunk) => link.read(chunk),
        ended: (notFound) => link.close(notFound ? missing : undefined),
      });
      if (!child) return link.close(missing);
      link.attach(child.input, Object.values(secrets));
    };
    void start().catch(() => link.close("The MCP server " + name + " could not be started."));
  }
}
