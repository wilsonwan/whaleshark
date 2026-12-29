import type { IncomingMessage } from "node:http";
import { isDeepStrictEqual } from "node:util";
import { minSecretLength, type McpDefinition } from "@whaleshark/protocol";
import type { GivenSecrets } from "../given-secrets.ts";
import type { AgentEnvironment } from "../agent-environment.ts";
import type { AgentProcessRecorder } from "../agent-records.ts";
import { commandEnvironment, startCommand, type Command } from "../mcp/command.ts";
import { shortCredential } from "../mcp/secrets.ts";
import type { McpList } from "../mcp/list.ts";
import type { SessionClock } from "../timeline.ts";
import type { Grant } from "./tokens.ts";
import { genAi } from "../record/genai.ts";
import { known, type Attributes } from "../record/index.ts";
import type { HttpOptions } from "./http-transport.ts";
import { RelayBudget, maxMcpSessionsPerToken } from "./relay-buffers.ts";
import { RelayLink, refuse, startMs, type RelayAnswer } from "./relay-link.ts";
import type { Writable } from "node:stream";
import type { decodeMessage } from "./relay-message.ts";
import { relayedHttp } from "./relayed-http.ts";
import { CommandCatalogues } from "./command-catalogue.ts";
import type { CommandLaunch } from "./command-connection.ts";

export interface RelaySession {
  project: string;
  agent: string;
  env: AgentEnvironment;
  secrets: GivenSecrets;
}

export interface HubOffer {
  /** Whether the hub answers now. Without it, no server of the hub works. */
  isReachable: boolean;
  servers: { id: string; name: string }[];
}

export interface HubLinkOptions {
  apps?: boolean;
  id: string;
  name: string;
  output: (bytes: Buffer) => void;
  fail: (reason: string) => void;
}

/** The MCP servers that run on the hub, for the agents of this computer. */
export interface HubServersForAgents {
  offer: (project: string, agent: string) => HubOffer;
  /** Gives what a session writes its messages to. Destroying it ends the session at the hub. */
  speak: (options: HubLinkOptions) => Writable;
  /** `follower` hears when what `offer` gives may have changed. */
  follow: (follower: () => void) => void;
}

export interface RelayOptions {
  apps?: import("../mcp/apps.ts").McpApps;
  hub?: HubServersForAgents;
  list: McpList;
  /** Hears of each call of a tool, with the id of its server. */
  used?: (server: string) => void;
  resolve?: HttpOptions["resolve"];
  folder: (session: string) => Promise<{ path: string }>;
  trusted: (project: string, session: string) => boolean;
  notice: (session: string, text: string) => void;
  processesFor: (session: string) => AgentProcessRecorder;
  log: (line: string) => void;
  clock: SessionClock;
}

const onHub = "hub-";
type HubTransport = { kind: "hub"; id: string };

interface Route {
  apps?: RelayOptions["apps"];
  id: string;
  name: string;
  transport: McpDefinition["transport"] | HubTransport;
  listener: URL;
  session: string;
  context: RelaySession;
  routes: Map<string, Route>;
  confirmed: boolean;
  notified: boolean;
  reading: AbortController;
  links: Set<RelayLink>;
}

const about = ({ session, context, transport }: Route): Attributes => ({
  [genAi.conversation]: session,
  [genAi.agent]: known(genAi.agent, context.agent),
  "whaleshark.mcp.transport": transport.kind,
});

export const perSession = 16;
export const perMachine = 64;

function sameExecution(a: McpDefinition["transport"], b: McpDefinition["transport"]) {
  if (a.kind === "command" && b.kind === "command")
    return isDeepStrictEqual({ ...a, startWithSession: false }, { ...b, startWithSession: false });
  return isDeepStrictEqual(a, b);
}

export class CommandRelay {
  readonly budget = new RelayBudget();
  readonly #catalogues = new CommandCatalogues();
  #options: RelayOptions;
  #grants = new Map<Grant, Map<string, Route>>();
  #groups = new Map<string, Map<string, Promise<void>>>();
  #count = 0;
  #slots: HttpOptions["slots"];

  constructor(options: RelayOptions) {
    this.#options = options;
    this.#slots = options.list.oauth.http.slots;
    options.list.oauth.http.resolve = options.resolve;
    options.list.follow((credential) => this.#refresh(credential));
    options.hub?.follow(() => this.#refreshHub());
  }

  offer(grant: Grant, context: RelaySession, url: string) {
    const routes = new Map<string, Route>();
    this.#grants.set(grant, routes);
    const add = (server: Pick<Route, "id" | "name" | "transport">) => {
      routes.set(server.id, {
        ...server,
        apps: context.agent === "codex" ? this.#options.apps : undefined,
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
    };
    const servers = this.#options.list.enabled(context.project, context.agent).flatMap((server) => {
      if (this.#options.list.hasShortCredential(server.id)) {
        this.#shortNotice(grant.session, server.name);
        return [];
      }
      return add(server);
    });
    return {
      servers: [...servers, ...this.#hubServers(grant.session, context).map(add)],
      mcpApp: (server: string, tool: string, input: unknown, result: Record<string, unknown>) => {
        const route = Array.from(routes.values()).find((r) => r.confirmed && r.name === server);
        return route?.apps?.match(route.session, route.links, tool, input, result);
      },
      confirmServers: (names: readonly string[]) => {
        for (const route of routes.values()) {
          if (names.includes(route.name)) route.confirmed = true;
          else this.#withdraw(route);
        }
      },
    };
  }

  #hubServers(session: string, { project, agent }: RelaySession) {
    const offer = this.#options.hub?.offer(project, agent);
    if (!offer?.servers.length) return [];
    if (!offer.isReachable) {
      const names = offer.servers.map(({ name }) => name).join(", ");
      this.#options.notice(
        session,
        "The hub cannot be reached now. This session works without its MCP servers: " + names + ".",
      );
      return [];
    }
    return offer.servers.map(({ id, name }) => ({
      id: onHub + id,
      name,
      transport: { kind: "hub" as const, id },
    }));
  }

  #refreshHub() {
    for (const routes of this.#grants.values())
      for (const route of routes.values()) {
        const { transport, context, name } = route;
        if (transport.kind !== "hub") continue;
        const { servers } = this.#options.hub!.offer(context.project, context.agent);
        if (!servers.some((server) => server.id === transport.id && server.name === name))
          this.#withdraw(route);
      }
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
    this.#catalogues.refresh(this.#options.list, credential);
    for (const routes of this.#grants.values()) {
      const first = routes.values().next().value;
      if (!first) continue;
      const { project, agent } = first.context;
      const enabled = this.#options.list.enabled(project, agent);
      for (const route of routes.values()) {
        if (route.transport.kind === "hub") continue;
        const next = enabled.find((server) => server.id === route.id);
        if (!next || !sameExecution(next.transport, route.transport)) {
          this.#withdraw(route);
          continue;
        }
        route.transport = next.transport;
        if (credential === route.id) {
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
        if (!this.#options.trusted(project, route.session))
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
    this.#catalogues.clear();
    return Promise.all([...this.#groups.values()].flatMap((groups) => [...groups.values()]));
  }

  find(grant: Grant, id: string) {
    const route = this.#grants.get(grant)?.get(id);
    return route?.confirmed ? route : undefined;
  }

  handle(
    route: Route,
    req: Pick<IncomingMessage, "method" | "headers">,
    res: RelayAnswer,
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
    if (context.agent === "codex" && route.links.size)
      return refuse(res, id, "The MCP server is already connected.");
    const transport = route.transport;
    if (transport.kind === "hub") {
      const link = this.#hubLink(route, transport, refused);
      if (!link) return res.writeHead(503).end();
      link.handle(res, method, version, body, elapsed);
      return;
    }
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
      const signsIn = transport.auth === "oauth";
      const token = signsIn ? list.oauth.available(route.id, transport, true) : undefined;
      if (signsIn && !token) return refuse(res, id, "Sign in to " + name + " in Whaleshark.");
      if (this.#slots.full) return res.writeHead(503).end();
      if (!this.#makeRoom(route)) return res.writeHead(503).end();
      const link: RelayLink = new RelayLink({
        clock,
        budget: this.budget,
        apps: route.apps,
        used: () => this.#options.used?.(route.id),
        secrets: context.secrets,
        name,
        refused,
        about: about(route),
        established: () => {
          route.links.delete(link);
          route.links.add(link);
        },
        ended: () => route.links.delete(link),
        http: relayedHttp({
          list,
          id: route.id,
          transport,
          credentials,
          listener: route.listener,
          slots: this.#slots,
          resolve,
          route: route.reading.signal,
          short,
          status: (code) =>
            log("MCP server " + route.id + " in session " + session + ": HTTP " + code),
        }),
      });
      if (token) link.bearer(token.access);
      route.links.add(link);
      link.handle(res, method, version, body, elapsed);
      return;
    }
    const active = route.links.values().next().value;
    if (!trusted(context.project, route.session)) return refuse(res, id, this.#untrusted(route));
    if (active?.starting) {
      refused("one start per address");
      return refuse(res, id, "The MCP server is already starting.");
    }
    const credentials: AgentEnvironment = this.#options.list.values(route.id) ?? {};
    if (Object.values(credentials).some(shortCredential)) {
      this.#shortNotice(session, name);
      this.#withdraw(route);
      return refuse(res, id, "The MCP server connection ended.");
    }
    active?.close();
    const link = new RelayLink({
      clock,
      budget: this.budget,
      apps: route.apps,
      used: () => this.#options.used?.(route.id),
      secrets: context.secrets,
      name,
      refused,
      about: about(route),
      command: {
        server: route.id,
        every: transport.startWithSession === true,
        credentials: Object.values(credentials),
        catalogues: this.#catalogues,
        launch: (start) => this.#launch(route, transport, credentials, start, refused),
      },
      ended: () => {
        route.links.delete(link);
        route.reading.abort();
        route.reading = new AbortController();
      },
    });
    route.links.add(link);
    link.handle(res, method, version, body, elapsed);
  }

  #reserve({ session, id }: Route, signal: AbortSignal) {
    const groups = this.#groups.get(session) ?? new Map<string, Promise<void>>();
    const previous = groups.get(id);
    if (!previous && (this.#count >= perMachine || groups.size >= perSession)) return;
    let resolve!: () => void;
    const done = new Promise<void>((finish) => {
      resolve = finish;
    });
    groups.set(id, done);
    this.#groups.set(session, groups);
    if (!previous) this.#count++;
    const slot: { previous?: Promise<void>; child?: ReturnType<typeof startCommand> } = {
      previous,
    };
    signal.addEventListener(
      "abort",
      () => {
        void Promise.all([previous, slot.child?.stop()]).then(() => {
          if (groups.get(id) === done) {
            groups.delete(id);
            this.#count--;
            if (!groups.size) this.#groups.delete(session);
          }
          resolve();
        });
      },
      { once: true },
    );
    return slot;
  }

  async #launch(
    route: Route,
    transport: Command,
    credentials: AgentEnvironment,
    start: CommandLaunch,
    refused: (limit: string) => void,
  ) {
    const { id, session, context, name } = route;
    const { clock, folder, trusted, list, log, processesFor } = this.#options;
    const { signal, since, initialize, cached, ended } = start;
    const full = () => {
      refused("16 groups per session or 64 per machine");
      ended("Too many MCP servers are running");
    };
    let slot;
    if (!cached || !this.#catalogues.has(id)) {
      slot = this.#reserve(route, signal);
      if (!slot) return full();
      await slot.previous;
      if (signal.aborted) return;
    }
    const { path } = await folder(session);
    if (signal.aborted) return;
    const eligible = () => {
      if (!route.confirmed || route.routes.get(id) !== route) return false;
      if (!trusted(context.project, session)) {
        ended(this.#untrusted(route));
        return false;
      }
      const current = list.enabled(context.project, context.agent).find((one) => one.id === id);
      if (!current || !sameExecution(current.transport, transport)) {
        this.#withdraw(route);
        return false;
      }
      const secrets = list.values(id);
      if (!secrets) {
        ended("The MCP server " + name + " needs a secret.");
        return false;
      }
      if (!isDeepStrictEqual(secrets, credentials)) {
        this.#catalogues.invalidate(id);
        if (Object.values(secrets).some(shortCredential)) this.#shortNotice(session, name);
        this.#withdraw(route);
        return false;
      }
      if (clock.now() - since < startMs) return true;
      ended("The MCP server " + name + " did not start within 30 seconds.");
      return false;
    };
    if (!eligible()) return;
    const env = commandEnvironment(context.env, transport, credentials);
    const key = this.#catalogues.key(id, transport, path, env, context.agent, initialize);
    if (cached?.(key)) return;
    if (!slot) {
      slot = this.#reserve(route, signal);
      if (!slot) return full();
      await slot.previous;
      if (signal.aborted || !eligible()) return;
    }
    const missing = "The MCP server " + name + " could not be started: its command was not found.";
    slot.child = startCommand({
      command: transport,
      env,
      folder: path,
      server: id,
      session,
      log,
      processes: processesFor(session),
      output: start.output,
      ended: (notFound) => ended(notFound ? missing : undefined),
    });
    if (!slot.child) return ended(missing);
    start.attach(key, slot.child.input);
  }

  /** Ends the oldest session of an address that has as many as it may have. */
  #makeRoom({ links }: Route): boolean {
    if (links.size < maxMcpSessionsPerToken) return true;
    const oldest = [...links].find((link) => !link.starting);
    oldest?.close();
    return oldest !== undefined;
  }

  #hubLink(route: Route, { id }: HubTransport, refused: (limit: string) => void) {
    if (!this.#makeRoom(route)) return undefined;
    const { name, context, links } = route;
    const link: RelayLink = new RelayLink({
      hub: true,
      clock: this.#options.clock,
      budget: this.budget,
      apps: route.apps,
      used: () => this.#options.used?.(route.id),
      secrets: context.secrets,
      name,
      refused,
      about: about(route),
      established: () => {
        links.delete(link);
        links.add(link);
      },
      ended: () => {
        links.delete(link);
        speaker.destroy();
      },
    });
    const speaker = this.#options.hub!.speak({
      apps: !!route.apps,
      id,
      name,
      output: (bytes) => link.read(bytes),
      fail: (reason) => link.close(reason),
    });
    links.add(link);
    link.attach(speaker, []);
    return link;
  }
}
