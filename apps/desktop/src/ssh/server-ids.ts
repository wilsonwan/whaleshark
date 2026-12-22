/** What the server at a connection says now: its id, and the epoch of its running process. */
export interface ToldServer {
  id: string;
  epoch: string;
}

export interface ServerAt {
  connection: string;
  /** The id remembered with the connection. */
  kept?: string;
  /** Absent while the connection has no server that tells one. */
  told?: ToldServer;
}

export interface SettledServers {
  /** The id each connection holds. */
  held: Map<string, string>;
  /** The connections whose server tells an id that another server, connected now, holds. */
  copies: Set<string>;
}

const remembers = ({ kept, told }: ServerAt) => kept !== undefined && (!told || told.id === kept);

/**
 * Two connections hold the same id only once both were connected at the same time and told the same
 * epoch, which is random and new at each start: that is one server reached in two ways. Any other
 * server that tells an id another connection holds, such as a copy of its data folder, is left
 * without one. Connections that remember their id go first, in the order given.
 */
export function settleServers(servers: readonly ServerAt[]): SettledServers {
  const held = new Map<string, string>();
  const copies = new Set<string>();
  const accepted: ServerAt[] = [];
  const order = [...servers.filter(remembers), ...servers.filter((server) => !remembers(server))];
  for (const server of order) {
    const id = server.told?.id ?? server.kept;
    if (id === undefined) continue;
    const holders = accepted.filter((other) => held.get(other.connection) === id);
    if (server.told && holders.length) {
      const running = holders.flatMap(({ told }) => told ?? []);
      const same = running.some(({ epoch }) => epoch === server.told!.epoch);
      if (!same && running.length) copies.add(server.connection);
      if (!same && (running.length || !remembers(server))) continue;
    }
    held.set(server.connection, id);
    accepted.push(server);
  }
  return { held, copies };
}
