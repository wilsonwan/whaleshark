import type { DatabaseSync } from "node:sqlite";
import {
  errorCode,
  hubMcpPrefix,
  maxHubMcpName,
  type HubState,
  type McpServer,
  type ParsedParams,
} from "@whaleshark/protocol";
import { MethodError } from "../method-error.ts";
import type { McpList } from "../mcp/list.ts";
import { meansThisComputer } from "../mcp/own-address.ts";
import { inTransaction } from "../session-store.ts";
import type { SessionClock } from "../timeline.ts";

const useStepMs = 60_000;

type Share = { server: string; active: boolean; computers: string[] | null };

function checkName(name: string): void {
  if (name.length > maxHubMcpName)
    throw new MethodError(
      errorCode.invalidParams,
      `The name of a server on the hub has at most ${maxHubMcpName} characters, because agents see it with ${hubMcpPrefix} in front.`,
    );
}

/** Which MCP servers of the hub's own list the other computers may use, and when they did. */
export class McpShares {
  readonly #db: DatabaseSync;
  readonly #list: McpList;
  readonly #clock: SessionClock;

  constructor(db: DatabaseSync, list: McpList, clock: SessionClock) {
    this.#db = db;
    this.#list = list;
    this.#clock = clock;
    list.checkRename = (id, name) => {
      if (this.#shares().some(({ server, active }) => active && server === id)) checkName(name);
    };
  }

  get state(): Required<Pick<HubState, "mcp" | "mcpBefore">> {
    const uses = this.#db.prepare(
      "SELECT computer, at FROM hub_mcp_uses WHERE server = ? ORDER BY at DESC",
    );
    const shares = this.#shares();
    return {
      mcp: shares
        .filter(({ active }) => active)
        .map(({ server, computers }) => ({
          server,
          computers,
          uses: uses
            .all(server)
            .map(({ computer, at }) => ({ computer: String(computer), at: Number(at) })),
        })),
      mcpBefore: shares.filter(({ active }) => !active).map(({ server }) => server),
    };
  }

  /** The servers that a computer may use now. */
  for(computer: string): McpServer[] {
    return this.#shares().flatMap(({ server, active, computers }) => {
      const listed = this.#list.get(server);
      return active && listed?.enabled && (computers === null || computers.includes(computer))
        ? [listed]
        : [];
    });
  }

  add({ computers, moved, by: _by, ...definition }: ParsedParams<"hub.mcpAdd">): McpServer {
    const { name, transport } = definition;
    checkName(name);
    if (moved && transport.kind === "http" && meansThisComputer(transport.url))
      throw new MethodError(
        errorCode.invalidParams,
        "The server stayed on its original computer. Its address means “this computer”, so the hub would try to reach itself. Use an address the hub can reach on the original computer.",
      );
    const server = this.#list.insert(definition);
    this.#put(server.id, computers);
    this.#list.refresh();
    return server;
  }

  /** Gives the server when a computer may use it that could not before. */
  share({ server, computers }: ParsedParams<"hub.mcpShare">): McpServer | undefined {
    const listed = this.#list.get(server);
    if (!listed) throw new MethodError(errorCode.notFound, "No MCP server has this id.");
    checkName(listed.name);
    const before = this.#shares().find((share) => share.server === server);
    this.#put(server, computers);
    const had = before?.active ? before.computers : [];
    const isWider =
      had !== null && (computers === null || computers.some((one) => !had.includes(one)));
    return isWider ? listed : undefined;
  }

  keep(server: string): void {
    this.#db.prepare("DELETE FROM hub_mcp WHERE server = ?").run(server);
  }

  /** The servers become this computer's own, when it stops being the hub. */
  end(): void {
    this.#db.exec("DELETE FROM hub_mcp_uses; UPDATE hub_mcp SET active = 0, computers = NULL");
  }

  /** A computer that was removed is no longer among the chosen ones, also when it joins again. */
  forget(computer: string): void {
    inTransaction(this.#db, () => {
      this.#db.prepare("DELETE FROM hub_mcp_uses WHERE computer = ?").run(computer);
      for (const { server, computers } of this.#shares())
        if (computers?.includes(computer))
          this.#db
            .prepare("UPDATE hub_mcp SET computers = ? WHERE server = ?")
            .run(JSON.stringify(computers.filter((one) => one !== computer)), server);
    });
  }

  /** Notes that a computer called a tool of a server. Whether the note is a new one. */
  used(server: string, computer: string): boolean {
    const now = this.#clock.now();
    const { changes } = this.#db
      .prepare(
        `INSERT INTO hub_mcp_uses (server, computer, at)
          SELECT server, ?, ? FROM hub_mcp WHERE server = ? AND active = 1
          ON CONFLICT (server, computer) DO UPDATE SET at = excluded.at WHERE at <= ?`,
      )
      .run(computer, now, server, now - useStepMs);
    return changes > 0;
  }

  #put(server: string, computers: string[] | null): void {
    this.#db
      .prepare(
        `INSERT INTO hub_mcp (server, active, computers) VALUES (?, 1, ?)
          ON CONFLICT (server) DO UPDATE SET active = 1, computers = excluded.computers`,
      )
      .run(server, computers && JSON.stringify(computers));
  }

  #shares(): Share[] {
    return this.#db
      .prepare("SELECT hub_mcp.* FROM hub_mcp JOIN mcp_servers ON id = server ORDER BY name")
      .all()
      .map(({ server, active, computers }) => ({
        server: String(server),
        active: active === 1,
        computers: computers === null ? null : (JSON.parse(String(computers)) as string[]),
      }));
  }
}
