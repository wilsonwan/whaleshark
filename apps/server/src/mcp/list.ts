import { isDeepStrictEqual } from "node:util";
import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  errorCode,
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
import { MethodError } from "../method-error.ts";
import type { ServerParts } from "../methods.ts";
import { inTransaction } from "../session-store.ts";
import { credentials, Secrets } from "./secrets.ts";

type Stored = McpDefinition & { id: string; createdAt: number; updatedAt: number };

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

export class McpList {
  #db: DatabaseSync;
  #directory: Directory;
  #secrets: Secrets;
  #servers = new Map<string, Stored>();

  constructor({
    db,
    directory,
    dataDir,
    uid,
  }: Pick<ServerParts, "db" | "directory" | "dataDir" | "uid">) {
    this.#db = db;
    this.#directory = directory;
    this.#secrets = new Secrets(dataDir, uid);
    for (const row of db.prepare("SELECT * FROM mcp_servers ORDER BY rowid").all()) {
      const id = String(row.id);
      const definition = mcpDefinitionSchema.parse({
        name: row.name,
        enabled: row.enabled === 1,
        transport: JSON.parse(String(row.transport)),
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
      : transport.kind === "http" && transport.auth === "oauth"
        ? "needs-sign-in"
        : "ok";
    return { ...server, transport, status };
  }

  refresh() {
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
    const data = { servers, switches };
    if (!isDeepStrictEqual(this.#directory.get("mcp", "machine")?.data, data))
      this.#directory.put({ kind: "mcp", id: "machine", data });
  }

  #checkName(name: string, id?: string) {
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

  /** Publishes nothing until refresh, so a batch produces one directory change. */
  insert(definition: McpDefinition, values?: Record<string, string>) {
    this.#checkName(definition.name);
    if (this.#servers.size >= maxMcpServers)
      throw new MethodError(errorCode.limitReached, "The machine already has 50 MCP servers.");
    const now = Date.now();
    const server = { ...definition, id: randomUUID(), createdAt: now, updatedAt: now };
    checkSize(server);
    const { id, name, enabled, transport } = server;
    try {
      if (values) {
        const { kind, names } = credentials(transport);
        for (const key of names)
          if (Object.hasOwn(values, key)) this.#secrets.set(id, kind, key, values[key]!);
      }
      this.#db
        .prepare(
          "INSERT INTO mcp_servers (id,name,enabled,transport,created_at,updated_at) VALUES (?,?,?,?,?,?)",
        )
        .run(id, name, Number(enabled), JSON.stringify(transport), now, now);
    } catch (error) {
      if (values) this.#secrets.remove(id);
      throw error;
    }
    this.#servers.set(id, server);
    return this.#listed(server);
  }

  update(params: ParsedParams<"mcp.update">) {
    const old = this.#get(params.id);
    const server = { ...old, ...params, updatedAt: Date.now() };
    const { id, name, enabled, transport, updatedAt } = server;
    this.#checkName(name, id);
    checkSize(server);
    inTransaction(this.#db, () => {
      this.#db
        .prepare("UPDATE mcp_servers SET name=?,enabled=?,transport=?,updated_at=? WHERE id=?")
        .run(name, Number(enabled), JSON.stringify(transport), updatedAt, id);
      const before = credentials(old.transport);
      const after = credentials(transport);
      for (const key of before.names) {
        if (before.kind !== after.kind || !after.names.includes(key))
          this.#secrets.set(id, before.kind, key, null);
      }
    });
    this.#servers.set(id, server);
    this.refresh();
    return this.#listed(server);
  }

  remove(id: string) {
    this.#get(id);
    inTransaction(this.#db, () => {
      this.#db.prepare("DELETE FROM mcp_servers WHERE id=?").run(id);
      this.#secrets.remove(id);
    });
    this.#servers.delete(id);
    this.refresh();
  }

  setSecret({ id, kind, name, value }: ParsedParams<"mcp.setSecret">) {
    const target = credentials(this.#get(id).transport);
    if (target.kind !== kind || !target.names.includes(name))
      throw new MethodError(errorCode.invalidParams, "This server has no such secret.");
    this.#secrets.set(id, kind, name, value);
    this.refresh();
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
        if (
          Number(db.prepare("SELECT count(*) AS count FROM mcp_switches").get()?.count) >=
          maxMcpSwitches
        )
          throw new MethodError(
            errorCode.limitReached,
            "The machine already has 1,000 MCP switches.",
          );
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
