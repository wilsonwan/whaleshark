import type { DatabaseSync } from "node:sqlite";
import type { Writable } from "node:stream";
import {
  errorCode,
  hubMcpPrefix,
  maxMcpSwitches,
  type HubState,
  type ParsedParams,
} from "@whaleshark/protocol";
import { osReason } from "../exit.ts";
import type { McpList } from "../mcp/list.ts";
import { MethodError } from "../method-error.ts";
import { inTransaction } from "../session-store.ts";
import type { SessionClock } from "../timeline.ts";
import type { HubLinkOptions, HubOffer, HubServersForAgents } from "../tools/command-relay.ts";
import { HubLine, type HubLineOptions } from "./mcp-line.ts";
import type { HubServer } from "./mcp-replies.ts";
import { hubSpeaker } from "./mcp-speaker.ts";
import { mcpProblem } from "./problems.ts";

/** How long the start of a session waits for the hub. */
export const prepareMs = 3000;

type Here = NonNullable<HubState["mcpHere"]>;
type Out = Here["out"][number];

/** Agents tell names apart in ways of their own. The strictest leaves out what joins the words. */
const alike = (name: string) => name.toLowerCase().replace(/[^a-z0-9]/g, "");

export interface McpHereOptions {
  db: DatabaseSync;
  clock: SessionClock;
  log: (line: string) => void;
  list: McpList;
  way: HubLineOptions["way"];
  changed: () => void;
  start?: HubLineOptions["start"];
}

/** The MCP servers of the hub on a computer that joined it. */
export class McpHere implements HubServersForAgents {
  readonly #options: McpHereOptions;
  readonly #line: HubLine;
  #hub: string | undefined;
  #known: HubServer[] = [];
  #ownNames = new Set<string>();
  #session = 0;
  #follower: () => void = () => {};
  #review = new Set<string>();
  #moving: AbortController | undefined;
  #gaveUpWaiting = false;

  constructor(options: McpHereOptions) {
    this.#options = options;
    const { db, clock, log, list, way, start } = options;
    this.#line = new HubLine({
      clock,
      log,
      way,
      start,
      servers: (servers) => this.#learn(servers),
      changed: () => this.#lineChanged(),
    });
    for (const { name } of db.prepare("SELECT name FROM hub_mcp_own_names").all())
      this.#ownNames.add(String(name));
    list.moveCancelled = (id) => this.#review.add(id);
    list.follow(() => this.#ownChanged());
    this.#ownChanged();
  }

  /** `hub` is the computer whose servers this one uses, if any. */
  use(hub: string | null, isHub: boolean): void {
    const next = hub === null || isHub ? undefined : hub;
    if (next === this.#hub) return;
    this.#hub = next;
    this.#review.clear();
    const { db } = this.#options;
    inTransaction(db, () => {
      for (const table of ["hub_mcp_known", "hub_mcp_out", "hub_mcp_moved"])
        db.prepare(`DELETE FROM ${table} WHERE hub IS NOT ?`).run(next ?? null);
    });
    this.#known = db
      .prepare("SELECT server, name, status FROM hub_mcp_known ORDER BY name")
      .all()
      .map(({ server, name, status }) => ({
        id: String(server),
        name: String(name),
        status: String(status),
      }));
    this.#reset();
  }

  /** Call it when there is another way to the hub. */
  joined(): void {
    if (this.#line.state !== "open") this.#reset();
  }

  #reset(): void {
    this.#moving?.abort();
    this.#gaveUpWaiting = false;
    this.#line.reset();
    this.#follower();
  }

  stop(): void {
    this.#moving?.abort();
    this.#line.reset();
  }

  get state(): Here | undefined {
    if (this.#hub === undefined) return undefined;
    const { state } = this.#line;
    const suppressed: string[] = [];
    const moved = this.#moved().filter(({ server, to, done }) => {
      if (!done || this.#known.some(({ id }) => id === to)) return true;
      suppressed.push(server);
      return false;
    });
    return {
      state,
      ...mcpProblem(state),
      servers: this.#known.map((server) => ({
        ...server,
        ...(this.#isTaken(server) && { taken: true as const }),
      })),
      out: this.#out(),
      moved,
      ...(suppressed.length && { suppressed }),
      ...(this.#review.size && { review: [...this.#review] }),
    };
  }

  /** Gives the hub a moment to answer before a session starts. */
  async prepare(): Promise<void> {
    if (this.#hub === undefined) return;
    if (this.#line.isOpen) return this.#finishMoves();
    const isUnlikely = this.#gaveUpWaiting || this.#line.hasFailed;
    const connecting = this.#line.connect();
    if (!this.#known.length && isUnlikely) return;
    const { clock } = this.#options;
    let timer: unknown;
    const late = new Promise<void>((resolve) => {
      timer = clock.setTimeout(() => {
        this.#gaveUpWaiting = true;
        resolve();
      }, prepareMs);
    });
    await Promise.race([connecting, late]);
    clock.clearTimeout(timer);
  }

  follow(follower: () => void): void {
    this.#follower = follower;
  }

  offer(project: string, agent: string): HubOffer {
    const out = this.#out();
    const usable = this.#known.filter(
      (server) =>
        server.status === "ok" &&
        !this.#isTaken(server) &&
        !out.some(
          (one) =>
            one.server === server.id &&
            (one.scope === "computer" || one.id === (one.scope === "project" ? project : agent)),
        ),
    );
    return {
      isReachable: this.#line.isOpen,
      servers: usable.map(({ id, name }) => ({ id, name: hubMcpPrefix + name })),
    };
  }

  speak({ id, name, output, fail, apps }: HubLinkOptions): Writable {
    const session = this.#nextSession();
    const speaker = hubSpeaker({
      name,
      server: id,
      session,
      output,
      fail,
      connect: () => this.#line.connect(),
      ask: (question, signal) => this.#line.ask(question, signal, apps),
    });
    speaker.once("close", () => this.#line.endSession(session));
    return speaker;
  }

  leaveOut({ server, scope, id = "", out }: ParsedParams<"hub.mcpLeaveOut">): void {
    const { db } = this.#options;
    const hub = this.#joinedHub();
    if (!out)
      db.prepare("DELETE FROM hub_mcp_out WHERE server = ? AND scope = ? AND id = ?").run(
        server,
        scope,
        id,
      );
    else {
      if (this.#out().length >= maxMcpSwitches)
        throw new MethodError(errorCode.limitReached, "Too many choices for the MCP servers.");
      db.prepare(
        "INSERT OR IGNORE INTO hub_mcp_out (hub, server, scope, id) VALUES (?, ?, ?, ?)",
      ).run(hub, server, scope, id);
    }
    this.#follower();
  }

  /** Switches a server of this computer off once the one on the hub in its place works. */
  move({ server, to, ifUnchanged }: ParsedParams<"hub.mcpMove">): void {
    const { db, list } = this.#options;
    const hub = this.#joinedHub();
    try {
      list.checkDefinition(server, ifUnchanged);
    } catch (error) {
      if (
        to !== null &&
        error instanceof MethodError &&
        error.code === errorCode.changed &&
        !this.#review.has(server)
      ) {
        this.#review.add(server);
        this.#options.changed();
      }
      throw error;
    }
    this.#review.delete(server);
    if (to === null) db.prepare("DELETE FROM hub_mcp_moved WHERE server = ?").run(server);
    else {
      db.prepare(
        "INSERT OR REPLACE INTO hub_mcp_moved (server, hub, target, done) VALUES (?, ?, ?, 0)",
      ).run(server, hub, to);
      void this.#line.connect().then(() => this.#finishMoves());
    }
  }

  #joinedHub(): string {
    if (this.#hub === undefined)
      throw new MethodError(errorCode.notAllowed, "This computer has not joined a hub.");
    return this.#hub;
  }

  #nextSession(): number {
    this.#session = (this.#session % 0x7fff_ffff) + 1;
    return this.#session;
  }

  #isTaken({ name }: HubServer): boolean {
    return this.#ownNames.has(alike(hubMcpPrefix + name));
  }

  #learn(servers: HubServer[]): void {
    this.#gaveUpWaiting = false;
    this.#known = servers;
    const { db } = this.#options;
    inTransaction(db, () => {
      db.exec("DELETE FROM hub_mcp_known");
      const insert = db.prepare(
        "INSERT INTO hub_mcp_known (hub, server, name, status) VALUES (?, ?, ?, ?)",
      );
      for (const { id, name, status } of servers) insert.run(this.#hub!, id, name, status);
    });
    this.#follower();
    this.#options.changed();
    this.#finishMoves();
  }

  /** A computer that may not use the hub any more forgets its servers. */
  #lineChanged(): void {
    const { state } = this.#line;
    this.#gaveUpWaiting = false;
    if (this.#hub !== undefined && (state === "gone" || state === "refused")) this.#learn([]);
    else this.#options.changed();
  }

  /**
   * A name that a server of this computer had stays its own. An agent may remember that a person
   * allowed the tools of that name.
   */
  #ownChanged(): void {
    const { db, list } = this.#options;
    for (const id of this.#review) if (!list.get(id)) this.#review.delete(id);
    const prefix = alike(hubMcpPrefix);
    const added = list
      .names()
      .map(alike)
      .filter((name) => name.startsWith(prefix) && !this.#ownNames.has(name));
    for (const name of added) {
      this.#ownNames.add(name);
      db.prepare("INSERT OR IGNORE INTO hub_mcp_own_names (name) VALUES (?)").run(name);
    }
    const isOnAgain = this.#moved().filter(({ server, done }) => done && list.get(server)?.enabled);
    for (const { server } of isOnAgain)
      db.prepare("DELETE FROM hub_mcp_moved WHERE server = ?").run(server);
    if (added.length) this.#follower();
  }

  #out(): Out[] {
    return this.#options.db
      .prepare("SELECT server, scope, id FROM hub_mcp_out ORDER BY server, scope, id")
      .all()
      .map(({ server, scope, id }) => ({
        server: String(server),
        scope: scope as Out["scope"],
        ...(id !== "" && { id: String(id) }),
      }));
  }

  #moved(): Here["moved"] {
    return this.#options.db
      .prepare("SELECT server, target, done FROM hub_mcp_moved ORDER BY server")
      .all()
      .map(({ server, target, done }) => ({
        server: String(server),
        to: String(target),
        done: done === 1,
      }));
  }

  #finishMoves(): void {
    if (this.#moving || !this.#line.isOpen) return;
    const ready = this.#moved().filter(
      ({ to, done }) => !done && this.#known.some(({ id, status }) => id === to && status === "ok"),
    );
    if (!ready.length) return;
    const moving = new AbortController();
    this.#moving = moving;
    const finish = async () => {
      const { db, list, log, changed } = this.#options;
      for (const { server, to } of ready) {
        const session = this.#nextSession();
        const outcome = await this.#line.ask({ do: "tools", session, server: to }, moving.signal);
        this.#line.endSession(session);
        if (moving.signal.aborted) return;
        const { changes } =
          "failure" in outcome
            ? { changes: 0 }
            : db
                .prepare("UPDATE hub_mcp_moved SET done = 1 WHERE server = ? AND target = ?")
                .run(server, to);
        if (!changes) continue;
        log(`The MCP server ${server} runs on the hub now and is off here`);
        list.update({ id: server, enabled: false });
        changed();
      }
    };
    void finish()
      .catch((error: unknown) =>
        this.#options.log(`Could not finish moving an MCP server to the hub: ${osReason(error)}`),
      )
      .finally(() => {
        if (this.#moving === moving) this.#moving = undefined;
      });
  }
}
