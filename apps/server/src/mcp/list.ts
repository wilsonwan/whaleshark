import { isDeepStrictEqual } from "node:util";
import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  errorCode,
  hostPathKind,
  hubMcpPrefix,
  maxMcpServerBytes,
  maxMcpServers,
  maxMcpSwitches,
  mcpDefinitionSchema,
  type McpDefinition,
  type McpServer,
  type McpSwitch,
  type ParsedParams,
} from "@whaleshark/protocol";
import type { Directory } from "../directory.ts";
import { hostPathError, nativePlatform } from "../host-paths.ts";
import { MethodError } from "../method-error.ts";
import type { ServerParts } from "../methods.ts";
import { inTransaction } from "../session-store.ts";
import { pruneHourly } from "../stored-files.ts";
import { systemSessionClock, type SessionClock } from "../timeline.ts";
import { OAuth } from "./oauth.ts";
import { credentials, oauth, sameClient, Secrets } from "./secrets.ts";

type Stored = McpDefinition & { id: string; createdAt: number; updatedAt: number };
type Transport = McpDefinition["transport"];

export function hostTransport(transport: Transport, platform: NodeJS.Platform): Transport {
  if (transport.kind !== "command") return transport;
  const { command } = transport;
  if (hostPathKind(command) === undefined && !command.startsWith("\\\\")) return transport;
  const error = hostPathError(command, platform);
  if (error) throw new MethodError(errorCode.invalidParams, error);
  if (platform === "win32") return { ...transport, command: command.replaceAll("/", "\\") };
  return transport;
}

function sameTransport(a: Transport, b: Transport) {
  if (a.kind !== "command" || b.kind !== "command") return isDeepStrictEqual(a, b);
  return isDeepStrictEqual(
    { ...a, startWithSession: a.startWithSession ?? false },
    { ...b, startWithSession: b.startWithSession ?? false },
  );
}

function keepStartup(next: Transport, old: Transport): Transport {
  if (
    next.kind === "command" &&
    old.kind === "command" &&
    next.startWithSession === undefined &&
    old.startWithSession !== undefined
  )
    return { ...next, startWithSession: old.startWithSession };
  return next;
}

export function enabledFor(
  server: Pick<McpServer, "id" | "enabled">,
  switches: readonly McpSwitch[],
  project: string,
  agent: string,
) {
  let enabled = server.enabled;
  for (const change of switches) {
    if (change.server !== server.id || change.id !== (change.scope === "project" ? project : agent))
      continue;
    if (!change.on) return false;
    enabled = true;
  }
  return enabled;
}

function checkSize(server: Stored) {
  if (Buffer.byteLength(JSON.stringify(server)) > maxMcpServerBytes)
    throw new MethodError(errorCode.invalidParams, "The MCP server exceeds 64 KiB.");
}

export function newServer(definition: McpDefinition): Stored {
  const now = Date.now();
  const server = { ...definition, id: randomUUID(), createdAt: now, updatedAt: now };
  checkSize(server);
  return server;
}

export class McpList {
  readonly oauth: OAuth;
  #db: DatabaseSync;
  #platform: NodeJS.Platform;
  #directory: Directory;
  #secrets: Secrets;
  #servers = new Map<string, Stored>();
  #switches: McpSwitch[] = [];
  readonly #followers = new Set<(credential?: string) => void>();
  /** Throws for a name that a server of this id cannot have. */
  checkRename?: (id: string, name: string) => void;

  moveCancelled?: (id: string) => void;

  /** `follower` hears of every change, with the id of the server whose key or sign-in changed. */
  follow(follower: (credential?: string) => void) {
    this.#followers.add(follower);
  }

  get(id: string): McpServer | undefined {
    const server = this.#servers.get(id);
    return server && this.#listed(server);
  }

  names(): string[] {
    return Array.from(this.#servers.values(), ({ name }) => name);
  }

  transport(id: string) {
    return this.#servers.get(id)?.transport;
  }

  enabled(project: string, agent: string) {
    const moved = new Set(
      this.#db
        .prepare("SELECT server FROM hub_mcp_moved WHERE done = 1")
        .all()
        .map((row) => String(row.server)),
    );
    return Array.from(this.#servers.values()).flatMap((server) =>
      !moved.has(server.id) && enabledFor(server, this.#switches, project, agent)
        ? [{ id: server.id, name: server.name, transport: server.transport }]
        : [],
    );
  }

  /** Every secret value of every server that can be read. */
  allSecrets(): string[] {
    return [...this.#servers.values()].flatMap(({ id, transport }) =>
      this.#secrets.all(id, transport),
    );
  }

  hasShortCredential(id: string) {
    const { transport } = this.#get(id);
    return this.#secrets.hasShortCredential(id, transport);
  }

  values(id: string) {
    const values = this.#secrets.values(id, this.#get(id).transport);
    if (!values) this.refresh();
    return values;
  }

  constructor(
    {
      db,
      directory,
      dataDir,
      uid,
      platform = nativePlatform,
      log,
    }: Pick<ServerParts, "db" | "directory" | "dataDir" | "uid"> &
      Partial<Pick<ServerParts, "log" | "platform">>,
    clock: SessionClock = systemSessionClock,
  ) {
    this.#db = db;
    this.#platform = platform;
    this.#directory = directory;
    this.#secrets = new Secrets(dataDir, uid, log);
    this.oauth = new OAuth(
      clock,
      this.#secrets,
      (id) => this.#get(id).transport,
      (id) => this.refresh(id),
    );
    for (const row of db.prepare("SELECT * FROM mcp_servers ORDER BY rowid").all()) {
      const id = String(row.id);
      const transport: unknown = JSON.parse(String(row.transport));
      const definition = mcpDefinitionSchema.parse({
        name: row.name,
        enabled: row.enabled === 1,
        transport,
      });
      this.#servers.set(id, {
        id,
        ...definition,
        createdAt: Number(row.created_at),
        updatedAt: Number(row.updated_at),
      });
    }
    this.refresh();
  }

  #get(id: string) {
    const server = this.#servers.get(id);
    if (!server) throw new MethodError(errorCode.notFound, "No MCP server has this id.");
    return server;
  }

  #listed(server: Stored): McpServer {
    const transport = this.#secrets.list(server.id, server.transport);
    const names = transport.kind === "command" ? transport.secretEnv : transport.secretHeaders;
    const status = names.some((secret) => !secret.set)
      ? "needs-secret"
      : oauth(server.transport) && !this.oauth.available(server.id, server.transport)
        ? "needs-sign-in"
        : "ok";
    return { ...server, transport, status };
  }

  startPruning(clock: SessionClock, fail: ServerParts["fail"]) {
    return pruneHourly({ clock, fail }, () => this.prune());
  }

  prune() {
    this.#secrets.prune(this.#servers);
    for (const { id, transport } of this.#servers.values())
      if (oauth(transport)) this.oauth.watchExpiry(id, transport);
    this.refresh();
  }

  refresh(credential?: string) {
    const servers = Array.from(this.#servers.values(), (server) => this.#listed(server));
    const switches = this.#db
      .prepare("SELECT * FROM mcp_switches ORDER BY rowid")
      .all()
      .map((row) => ({
        server: String(row.server),
        scope: row.scope as McpSwitch["scope"],
        id: String(row.id),
        on: row.switched_on === 1,
      }));
    this.#switches = switches;
    for (const follower of this.#followers) follower(credential);
    const data = { servers, switches };
    if (!isDeepStrictEqual(this.#directory.get("mcp", "machine")?.data, data))
      this.#directory.put({ kind: "mcp", id: "machine", data });
  }

  #checkName(name: string, id?: string) {
    const old = id === undefined ? undefined : this.#servers.get(id)?.name;
    if (name !== old && name.startsWith(hubMcpPrefix))
      throw new MethodError(
        errorCode.invalidParams,
        `Names that begin with ${hubMcpPrefix} are for the servers on the hub. Choose another name.`,
      );
    if (id !== undefined && name !== old) this.checkRename?.(id, name);
    for (const server of this.#servers.values()) {
      if (server.id !== id && server.name === name)
        throw new MethodError(errorCode.conflict, "An MCP server already has this name.");
    }
  }

  add(definition: McpDefinition) {
    const server = this.insert(definition);
    this.refresh();
    return server;
  }

  #checkSwitchRoom() {
    const db = this.#db;
    if (
      Number(db.prepare("SELECT count(*) AS count FROM mcp_switches").get()?.count) >=
      maxMcpSwitches
    )
      throw new MethodError(
        errorCode.limitReached,
        "This connection already has 1,000 MCP switches.",
      );
  }

  #prepare(definition: McpDefinition, project?: string) {
    if (project !== undefined) this.#checkSwitchRoom();
    this.#checkName(definition.name);
    if (this.#servers.size >= maxMcpServers)
      throw new MethodError(errorCode.limitReached, "This connection already has 50 MCP servers.");
    return newServer({
      ...definition,
      transport: hostTransport(definition.transport, this.#platform),
    });
  }

  checkAddition(definition: McpDefinition, project?: string) {
    this.#prepare(definition, project);
  }

  addFromSession(
    definition: McpDefinition,
    project: string | undefined,
    values?: Record<string, string>,
    commit: (write: () => void) => void = (write) => inTransaction(this.#db, write),
  ) {
    const server = this.#insert(definition, values, project, commit);
    this.refresh();
    return server;
  }

  /** Publishes nothing until refresh, so a batch produces one directory change. */
  insert(definition: McpDefinition, values?: Record<string, string>) {
    return this.#insert(definition, values, undefined, (write) => write());
  }

  #insert(
    definition: McpDefinition,
    values: Record<string, string> | undefined,
    project: string | undefined,
    commit: (write: () => void) => void,
  ) {
    const server = this.#prepare(definition, project);
    const { id, name, enabled, transport, createdAt, updatedAt } = server;
    try {
      if (values) {
        const { kind, names } = credentials(transport);
        for (const key of names)
          if (Object.hasOwn(values, key)) this.#secrets.set(id, kind, key, values[key]!);
      }
      commit(() => {
        this.#db
          .prepare(
            "INSERT INTO mcp_servers (id,name,enabled,transport,created_at,updated_at) VALUES (?,?,?,?,?,?)",
          )
          .run(id, name, Number(enabled), JSON.stringify(transport), createdAt, updatedAt);
        if (project !== undefined)
          this.#db
            .prepare(
              "INSERT INTO mcp_switches (server,scope,id,switched_on) VALUES (?, 'project', ?, 1)",
            )
            .run(id, project);
      });
    } catch (error) {
      if (values) this.#secrets.remove(id);
      throw error;
    }
    this.#servers.set(id, server);
    return this.#listed(server);
  }

  checkDefinition(id: string, ifUnchanged?: Partial<McpDefinition>) {
    const old = this.#get(id);
    if (
      (ifUnchanged?.name !== undefined && old.name !== ifUnchanged.name) ||
      (ifUnchanged?.enabled !== undefined && old.enabled !== ifUnchanged.enabled) ||
      (ifUnchanged?.transport && !sameTransport(old.transport, ifUnchanged.transport))
    )
      throw new MethodError(errorCode.changed, "This server changed elsewhere. Open it again.");
    return old;
  }

  update({ ifUnchanged, ...params }: ParsedParams<"mcp.update">) {
    if (params.transport) params.transport = hostTransport(params.transport, this.#platform);
    if (params.transport?.kind === "command" && params.transport.startWithSession === undefined) {
      const saved = this.#get(params.id).transport;
      params.transport = keepStartup(params.transport, saved);
      if (ifUnchanged?.transport)
        ifUnchanged = { ...ifUnchanged, transport: keepStartup(ifUnchanged.transport, saved) };
    }
    const old = this.checkDefinition(params.id, ifUnchanged);
    const server = { ...old, ...params, updatedAt: Date.now() };
    const { id, name, enabled, transport, updatedAt } = server;
    this.#checkName(name, id);
    checkSize(server);
    if (params.transport) this.#secrets.checkChange(id, old.transport, transport);
    const cancelled = inTransaction(this.#db, () => {
      this.#db
        .prepare("UPDATE mcp_servers SET name=?,enabled=?,transport=?,updated_at=? WHERE id=?")
        .run(name, Number(enabled), JSON.stringify(transport), updatedAt, id);
      if (name === old.name && enabled === old.enabled && sameTransport(transport, old.transport))
        return false;
      return this.#db.prepare("DELETE FROM hub_mcp_moved WHERE server = ? AND done = 0").run(id)
        .changes;
    });
    this.#servers.set(id, server);
    if (cancelled) this.moveCancelled?.(id);
    if (sameClient(old.transport, transport)) this.oauth.cancelAttempt(id);
    else this.oauth.changed(id);
    if (params.transport) this.#secrets.pruneServer(id, transport, { previous: old.transport });
    this.refresh();
    return this.#listed(server);
  }

  remove(id: string) {
    const server = this.#get(id);
    const restore =
      server.transport.kind === "command"
        ? this.#secrets.archiveCommand(
            id,
            JSON.stringify({
              server,
              switches: this.#switches.filter((item) => item.server === id),
            }),
          )
        : undefined;
    try {
      this.#db.prepare("DELETE FROM mcp_servers WHERE id=?").run(id);
    } catch (error) {
      restore?.();
      throw error;
    }
    this.oauth.changed(id);
    this.#servers.delete(id);
    if (!restore) this.#secrets.pruneServer(id);
    this.refresh();
  }

  setSecret({ id, kind, name, value }: ParsedParams<"mcp.setSecret">) {
    const transport = this.#get(id).transport;
    if (kind === "oauth") {
      if (!oauth(transport) || !transport.clientId)
        throw new MethodError(
          errorCode.invalidParams,
          "Save an OAuth client id before setting its secret.",
        );
      this.oauth.changed(id);
      try {
        this.#secrets.replaceClient(id, transport, value);
      } catch {
        throw new MethodError(
          errorCode.invalidParams,
          "Cannot update the MCP client secret. Check the private credential folder.",
        );
      } finally {
        this.#secrets.pruneServer(id, transport);
        this.refresh(id);
      }
      return;
    }
    const target = credentials(transport);
    if (target.kind !== kind || !target.names.includes(name))
      throw new MethodError(errorCode.invalidParams, "This server has no such secret.");
    this.#secrets.set(id, kind, name, value);
    this.oauth.cancelAttempt(id);
    this.refresh(id);
  }

  setSwitch({ server, scope, id, on }: ParsedParams<"mcp.setSwitch">) {
    this.#get(server);
    const db = this.#db;
    if (on === null) {
      db.prepare("DELETE FROM mcp_switches WHERE server=? AND scope=? AND id=?").run(
        server,
        scope,
        id,
      );
    } else {
      const changed = db
        .prepare("UPDATE mcp_switches SET switched_on=? WHERE server=? AND scope=? AND id=?")
        .run(Number(on), server, scope, id);
      if (!changed.changes) {
        this.#checkSwitchRoom();
        db.prepare("INSERT INTO mcp_switches (server,scope,id,switched_on) VALUES (?,?,?,?)").run(
          server,
          scope,
          id,
          Number(on),
        );
      }
    }
    this.refresh();
  }
}
