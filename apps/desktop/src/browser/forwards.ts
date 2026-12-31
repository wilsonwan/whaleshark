import { createServer, type Server, type ServerOpts, type Socket } from "node:net";
import {
  BrowserReadError,
  browserOpenInput,
  entityIdSchema,
  maxForwardStreams,
  portForwardFamilyFeature,
} from "@whaleshark/protocol";
import { address, validPort } from "./address";
import type { Platform } from "../platform";
import type { ServerConnection } from "../server-connection";
import type { SshLinks } from "../ssh/link";
import type { MachineRegistry } from "../ssh/machines";
import { appStream, sshStream, type Stream, type StreamStatus } from "./streams";

export interface Target {
  machine: string;
  route: number;
  session: string;
}
export type Choice = NonNullable<ReturnType<Forwards["select"]>> & {
  website?: true;
  serverOrigin?: string;
  streamResult?: () => StreamStatus | undefined;
  release?: () => void;
};
type Action = Target &
  (
    | { action: "list" }
    | { action: "create"; connection: number; remote: number; family?: 4 | 6 }
    | { action: "retry"; connection: number; id: number }
    | { action: "open"; id: number; generation: number }
    | { action: "close"; id: number }
  );
type Failure = "bind" | "update" | "forwarding_disabled";
type Binding = { port: number; server: Server; connection: number; generation: number };
type State =
  | { state: "waiting" }
  | { state: "failed"; reason: Failure }
  | { state: "starting"; bind: Binding }
  | { state: "open"; bind: Binding; result?: StreamStatus };
interface Forward extends Target {
  id: number;
  remote: number;
  family: 4 | 6 | undefined;
  local: number | null;
  status: State;
  retire: () => void;
  personal: boolean;
  agentUses: number;
}
interface Options {
  registry: MachineRegistry;
  commands: SshLinks["commands"];
  platform: Platform;
  open(target: Target, connection: number, text: string): void;
  usesLocalPort?(port: number): boolean;
  log(line: string): void;
  changed(revision: number): void;
  server?: (options: ServerOpts) => Server;
}

export function positive(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

export function targetValid(input: unknown): input is Target {
  if (!input || typeof input !== "object" || Array.isArray(input)) return false;
  const { machine, route, session } = input as Target;
  return (
    typeof machine === "string" &&
    /^(local|[a-f0-9]{12})$/.test(machine) &&
    positive(route) &&
    entityIdSchema.safeParse(session).success
  );
}

function valid(input: unknown): input is Action {
  if (!input || typeof input !== "object" || Array.isArray(input)) return false;
  const data = input as Record<string, unknown>;
  const { action, connection, remote, id, generation } = data;
  if (!targetValid(input)) return false;
  const count = Object.keys(data).length;
  switch (action) {
    case "list":
      return count === 4;
    case "create":
      return (
        count === (data.family === 4 || data.family === 6 ? 7 : 6) &&
        positive(connection) &&
        validPort(remote)
      );
    case "retry":
      return count === 6 && positive(connection) && positive(id);
    case "open":
      return count === 6 && positive(id) && positive(generation);
    case "close":
      return count === 5 && positive(id);
    default:
      return false;
  }
}

function same(a: Target, b: Target) {
  return a.machine === b.machine && a.route === b.route && a.session === b.session;
}

function failure(status: State) {
  if (status.state === "failed") return status.reason;
  if (status.state === "open" && status.result && status.result !== "ok") return status.result;
  return null;
}

export class Forwards {
  #options: Options;
  #windows: boolean;
  #records = new Set<Forward>();
  #waiting = new Set<() => void>();
  #streams = new Set<{ record: Forward; abort: AbortController }>();
  #revision = 1;
  #next = 1;
  #off: () => void;
  #closed = false;

  constructor(options: Options) {
    this.#options = options;
    this.#windows = !options.platform.sshMultiplexing;
    this.#off = options.registry.machines.onChange(() => {
      for (const record of this.#records) this.#sync(record);
      this.#changed();
    });
  }

  #changed() {
    this.#options.changed(++this.#revision);
    for (const check of this.#waiting) check();
  }

  #log(record: Forward, outcome: string) {
    const local = record.local ? " local=" + record.local : "";
    this.#options.log(`Forward ${record.machine} remote=${record.remote}${local} ${outcome}`);
  }

  #target({ machine, route }: Target) {
    const target = this.#options.registry.target(machine);
    if (
      target?.active &&
      target.connection.machine === machine &&
      target.route === route &&
      !target.signal.aborted
    )
      return target;
  }

  #reason(connection: ServerConnection, session: string, family?: 4 | 6) {
    if (connection.liveConnection === undefined)
      return connection.state.state === "needs-person" ? "needs-person" : "offline";
    const membership = connection.directory.session(session);
    if (membership === "missing" || membership === "archived") return membership;
    const byServer = this.#byServer(connection);
    if (
      byServer &&
      (!connection.forwardClient ||
        (family && !connection.forwardClient.features.includes(portForwardFamilyFeature)))
    )
      return "update";
    if (membership === "unknown") return "syncing";
    if (byServer) {
      const allowed = connection.directory.allowPortForwardStreams;
      if (allowed === false) return "forwarding_disabled";
      if (allowed === undefined) return "syncing";
    }
    return null;
  }

  #byServer({ portForwardStreams }: Pick<ServerConnection, "portForwardStreams">) {
    return this.#windows || portForwardStreams;
  }

  #limit(target: Target) {
    const records = [...this.#records];
    if (records.filter((r) => same(r, target)).length >= 8) return "session";
    if (records.filter((r) => r.machine === target.machine).length >= 16) return "machine";
    return records.length >= 64 ? "app" : null;
  }

  #live(record: Forward, bind: Binding) {
    const connection = this.#target(record)?.connection;
    return (
      this.#records.has(record) &&
      "bind" in record.status &&
      record.status.bind === bind &&
      connection?.liveConnection === bind.connection &&
      !this.#reason(connection, record.session, record.family)
    );
  }

  /** The ports of a server on this computer need no forwarding, but Linux in Windows has its own. */
  #direct({ machine }: Target) {
    return machine === "local" && this.#options.platform.localServer;
  }

  watch(scope: Target) {
    const directory = this.#target(scope)?.connection.directory;
    if (directory && !directory.watching) directory.watch();
  }

  website(scope: Target, connection: number, url: URL): Choice | undefined {
    const target = this.#target(scope);
    if (!target) return;
    const client = target.connection;
    if (!client.directory.watching) client.directory.watch();
    const current = () =>
      !this.#closed &&
      this.#target(scope)?.connection === client &&
      client.liveConnection === connection &&
      client.directory.session(scope.session) === "present" &&
      client.directory.interrupted(scope.session) !== "retired";
    if (current())
      return {
        website: true,
        url,
        current,
        signal: target.signal,
        browser: undefined,
        preview: true,
      };
  }

  select(scope: Target, connection: number, text: string, forAgent = false) {
    const target = this.#target(scope);
    if (!target) return;
    const local = this.#direct(scope);
    const client = target.connection;
    if (!client.directory.watching) client.directory.watch();
    const bare = /^[0-9]{1,5}$/.test(text);
    const parsed = bare ? undefined : address(text, true);
    if (!bare && !parsed) return;
    if (!local && parsed?.hostname === "[::1]") return;
    const port = parsed
      ? Number(parsed.port || (parsed.protocol === "https:" ? 443 : 80))
      : Number(text);
    if (!validPort(port)) return;
    const record = local
      ? undefined
      : [...this.#records].find(
          (r) => same(r, scope) && (bare ? !r.family && r.remote === port : r.local === port),
        );
    const bind = record?.status.state === "open" ? record.status.bind : undefined;
    const actual = local ? port : record?.local;
    if (!actual) return;
    const current = () => {
      if (
        this.#closed ||
        this.#target(scope)?.connection !== client ||
        client.liveConnection !== connection ||
        this.#reason(client, scope.session) ||
        client.directory.interrupted(scope.session) === "retired"
      )
        return false;
      if (local)
        return ![...this.#records].some(
          (r) => r.local === port || ("bind" in r.status && r.status.bind.port === port),
        );
      return (
        !!record &&
        !!bind &&
        record.status.state === "open" &&
        record.local === actual &&
        bind.server.listening &&
        this.#live(record, bind)
      );
    };
    if (!current()) return;
    if (record && !forAgent) record.personal = true;
    const url = parsed ?? new URL("http://localhost:" + actual);
    if (!local) url.hostname = "127.0.0.1";
    return {
      ...(record &&
        !forAgent && {
          streamResult: () => (record.status.state === "open" ? record.status.result : undefined),
          remoteOrigin: new URL(
            `${url.protocol}//${record.family === 6 ? "[::1]" : record.family === 4 ? "127.0.0.1" : "localhost"}:${record.remote}`,
          ).origin,
        }),
      browser: client.browser,
      preview: client.browserPreview,
      url,
      current,
      signal: target.signal,
    };
  }

  async selectAgent(
    scope: Target,
    connection: number,
    text: string,
    signal: AbortSignal,
  ): Promise<Choice | undefined> {
    signal.throwIfAborted();
    if (!browserOpenInput.safeParse({ url: text }).success)
      throw new BrowserReadError("not_allowed");
    if (this.#direct(scope)) return this.select(scope, connection, text, true);
    const address = new URL(text);
    const remote = Number(address.port || (address.protocol === "https:" ? 443 : 80));
    if (address.hostname === "localhost") address.hostname = "127.0.0.1";
    const id = await this.request(
      {
        ...scope,
        action: "create",
        connection,
        remote,
        family: address.hostname === "[::1]" ? 6 : 4,
      },
      true,
    );
    const record = [...this.#records].find((r) => r.id === id && same(r, scope));
    if (!record) return;
    record.agentUses++;
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      if (--record.agentUses === 0 && !record.personal) this.#remove(record);
    };
    if (record.status.state === "starting")
      await new Promise<void>((resolve) => {
        const check = () => {
          if (!signal.aborted && this.#records.has(record) && record.status.state === "starting")
            return;
          this.#waiting.delete(check);
          signal.removeEventListener("abort", check);
          resolve();
        };
        this.#waiting.add(check);
        signal.addEventListener("abort", check);
        check();
      });
    if (
      !signal.aborted &&
      this.#records.has(record) &&
      record.status.state === "open" &&
      record.local
    ) {
      const serverOrigin = address.origin;
      address.hostname = "127.0.0.1";
      address.port = String(record.local);
      const choice = this.select(scope, connection, address.href, true);
      const status = record.status;
      if (choice) return { ...choice, serverOrigin, streamResult: () => status.result, release };
    }
    release();
  }

  async request(input: unknown, forAgent = false) {
    if (this.#closed || !valid(input) || this.#direct(input)) return;
    const target = this.#target(input);
    if (!target) return;
    const { connection, signal, name } = target;
    const { machine, route, session, action } = input;
    const scope = { machine, route, session };
    const rows = [...this.#records].filter((r) => same(r, scope));
    if (action === "list") {
      if (!connection.directory.watching) connection.directory.watch();
      const reason = this.#reason(connection, session);
      if (reason === "missing") return;
      return {
        ...scope,
        revision: this.#revision,
        name,
        windows: this.#byServer(connection),
        reason,
        connection: connection.liveConnection ?? null,
        limit: this.#limit(scope),
        rows: rows.map(({ id, remote, local, status, family }) => ({
          ...(family && { family }),
          id,
          remote,
          local,
          state: status.state,
          reason: failure(status),
          generation: status.state === "open" ? status.bind.generation : null,
        })),
      };
    }
    if (action === "create") {
      if (
        connection.liveConnection !== input.connection ||
        this.#reason(connection, session, input.family)
      )
        return;
      if (!connection.directory.watching) connection.directory.watch();
      const { family } = input;
      const existing = rows.find(
        (r) =>
          r.remote === input.remote &&
          (r.family === family ||
            (forAgent && family === 4 && !r.family && !this.#byServer(connection))),
      );
      if (existing) {
        if (!forAgent) existing.personal = true;
        if (existing.status.state === "failed")
          this.#start(existing, input.connection, undefined, forAgent);
        return existing.id;
      }
      if (this.#limit(scope)) return;
      const retire = () => this.#remove(record);
      const record: Forward = {
        ...scope,
        personal: !forAgent,
        agentUses: 0,
        id: this.#next++,
        remote: input.remote,
        family,
        local: null,
        status: { state: "waiting" },
        retire: () => signal.removeEventListener("abort", retire),
      };
      this.#records.add(record);
      signal.addEventListener("abort", retire, { once: true });
      this.#log(record, "created");
      this.#start(record, input.connection);
      return record.id;
    }
    const record = rows.find((r) => r.id === input.id);
    if (!record) return;
    const status = record.status;
    if (action === "close") this.#remove(record);
    else if (action === "retry" && status.state === "failed") {
      if (
        connection.liveConnection === input.connection &&
        !this.#reason(connection, session, record.family)
      )
        this.#start(record, input.connection);
    } else if (
      action === "open" &&
      status.state === "open" &&
      status.bind.generation === input.generation &&
      this.#live(record, status.bind) &&
      status.bind.server.listening
    ) {
      try {
        this.#options.open(
          scope,
          status.bind.connection,
          record.family ? "http://127.0.0.1:" + record.local : String(record.remote),
        );
      } catch {
        return;
      }
    } else return;
    return record.id;
  }

  #stop(record: Forward) {
    const old = record.status;
    record.status = { state: "waiting" };
    if ("bind" in old) old.bind.server.close();
    for (const stream of this.#streams) if (stream.record === record) stream.abort.abort();
  }

  #remove(record: Forward) {
    if (!this.#records.delete(record)) return;
    record.retire();
    this.#stop(record);
    this.#log(record, "closed");
    this.#changed();
  }

  #fail(record: Forward, reason: Failure) {
    if (record.status.state === "failed" && record.status.reason === reason) return;
    this.#stop(record);
    record.status = { state: "failed", reason };
    this.#log(record, reason);
    this.#changed();
  }

  #sync(record: Forward) {
    if (!this.#records.has(record)) return;
    const connection = this.#target(record)?.connection;
    if (!connection) return this.#remove(record);
    const reason = this.#reason(connection, record.session, record.family);
    const interruption = connection.directory.interrupted(record.session);
    if (reason === "archived" || reason === "missing" || interruption === "retired")
      return this.#remove(record);
    if (this.#byServer(connection) && interruption === "disabled")
      return this.#fail(record, "forwarding_disabled");
    if (reason === "update" || reason === "forwarding_disabled") return this.#fail(record, reason);
    if (
      "bind" in record.status &&
      (reason || record.status.bind.connection !== connection.liveConnection)
    )
      this.#stop(record);
    if (!reason && record.status.state === "waiting") {
      this.#log(record, "remade");
      this.#start(record, connection.liveConnection!);
    }
  }

  #start(
    record: Forward,
    connection: number,
    port = record.local ?? (record.remote >= 1024 ? record.remote : 0),
    forAgent = !record.personal,
  ) {
    const occupied = (value: number) => forAgent && this.#options.usesLocalPort?.(value);
    if (port && occupied(port)) port = 0;
    const owner = this.#target(record)?.connection;
    const server = (this.#options.server ?? createServer)({
      pauseOnConnect: true,
      allowHalfOpen: true,
      highWaterMark: owner && this.#byServer(owner) ? undefined : 0,
    });
    const bind = { port, server, connection, generation: this.#next++ };
    record.status = { state: "starting", bind };
    const failed = () => {
      server.close();
      if (!this.#live(record, bind)) return;
      if (port && record.status.state === "starting") {
        const next = record.remote >= 1024 && port !== record.remote ? record.remote : 0;
        this.#start(record, connection, next, forAgent);
      } else this.#fail(record, "bind");
    };
    server.on("error", failed);
    server.on("connection", (socket) => this.#accept(record, bind, socket));
    server.once("listening", () => {
      if (!this.#live(record, bind)) return void server.close();
      const address = server.address();
      if (
        !address ||
        typeof address === "string" ||
        address.address !== "127.0.0.1" ||
        !validPort(address.port) ||
        address.port < 1024 ||
        occupied(address.port)
      )
        return this.#fail(record, "bind");
      record.local = address.port;
      record.status = { state: "open", bind };
      this.#changed();
    });
    this.#changed();
    if (!this.#live(record, bind)) return this.#sync(record);
    try {
      server.listen({ host: "127.0.0.1", port, exclusive: true });
    } catch {
      failed();
    }
  }

  #report(record: Forward, bind: Binding, result: StreamStatus) {
    if (record.status.state !== "open" || !this.#live(record, bind)) return;
    if (result === "forwarding_disabled") {
      const directory = this.#target(record)!.connection.directory;
      for (const other of this.#records)
        if (other.machine === record.machine) this.#fail(other, result);
      directory.recheck();
    } else if (result === "session_archived" || result === "not_found") {
      for (const other of this.#records) if (same(record, other)) this.#remove(other);
    } else {
      const previous = failure(record.status);
      record.status.result = result;
      if (failure(record.status) !== previous) this.#changed();
    }
  }

  #accept(record: Forward, bind: Binding, socket: Socket) {
    socket.on("error", () => socket.destroy());
    const current = () => record.status.state === "open" && this.#live(record, bind);
    const connection = this.#target(record)?.connection;
    if (!connection || !current()) return socket.destroy();
    const report = (result: StreamStatus) => this.#report(record, bind, result);
    if (
      this.#streams.size >= maxForwardStreams ||
      [...this.#streams].filter((s) =>
        this.#byServer(connection) ? same(s.record, record) : s.record === record,
      ).length >= 16
    ) {
      report("limit_reached");
      return socket.destroy();
    }
    const slot = { record, abort: new AbortController() };
    this.#streams.add(slot);
    const signal = slot.abort.signal;
    const closed = new Promise<void>((resolve) => socket.once("close", resolve));
    signal.addEventListener("abort", () => socket.destroy(), { once: true });
    const stream: Stream = {
      machine: record.machine,
      socket,
      session: record.session,
      remote: record.remote,
      ipv6: record.family === 6,
      agentPreview: record.agentUses > 0,
      signal,
      current,
      report,
    };
    const setup = this.#options.commands.get(connection);
    const run = this.#byServer(connection)
      ? appStream(
          (endpoint) =>
            connection.forwardClient!.openPortForward(
              stream.session,
              stream.remote,
              endpoint,
              record.family,
            ),
          stream,
        )
      : setup
        ? sshStream(setup, stream)
        : Promise.reject(new Error("Missing SSH link"));
    void run
      .catch(() => {
        report("connect_failed");
        socket.destroy();
      })
      .then(() => closed)
      .then(() => this.#streams.delete(slot));
  }

  close() {
    this.#closed = true;
    this.#off();
    for (const record of this.#records) this.#remove(record);
  }
}
