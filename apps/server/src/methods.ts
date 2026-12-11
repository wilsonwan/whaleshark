import type { EventData, EventName, MethodName, ParsedParams, Result } from "@whaleshark/protocol";
import type { DatabaseSync } from "node:sqlite";
import type { Clock } from "./connection.ts";
import type { Directory } from "./directory.ts";
import { Folders, type FolderReader } from "./folders.ts";
import { Projects } from "./projects.ts";

/** What a handler can do on the connection its request came from. */
export interface Call {
  /** Sends an event to the client, as long as the connection is open. */
  sendEvent<N extends EventName>(name: N, data: EventData<N>): void;
  /**
   * Keeps a subscription to a stream for this connection. It ends the connection's earlier
   * subscription to the same stream, and is ended when the connection ends, or at once when this
   * call's reply cannot be sent. A handler that subscribes is synchronous, so that its reply is
   * written before any event the subscription sends.
   */
  subscribe(stream: string, unsubscribe: () => void): void;
}

/** A handler for each method in the protocol's method table, given its parsed params. */
export type Handlers = {
  [M in MethodName]: (params: ParsedParams<M>, call: Call) => Result<M> | Promise<Result<M>>;
};

/** The parts of the running server that the handlers read. */
export interface ServerParts {
  directory: Directory;
  db: DatabaseSync;
  /** The data folder, by its real path. */
  dataDir: string;
  /** The home folder, as the operating system gives it to the server process. */
  home: string;
  log: (line: string) => void;
}

/** What the handlers are built with, apart from the running server's parts. */
export interface HandlerOptions {
  /** The most projects the server holds. */
  maxProjects: number;
  /** Where a listing reads folders. The file system unless a test gives a fake. */
  reader?: FolderReader;
  /** The clock that times a listing. The system's unless a test gives a fake. */
  clock?: Clock;
}

/**
 * Builds the method handlers on the parts of a running server. It reads every stored project and
 * puts each in the directory.
 */
export function createHandlers(parts: ServerParts, options: HandlerOptions): Handlers {
  const { directory } = parts;
  const projects = new Projects({
    db: parts.db,
    directory,
    log: parts.log,
    limit: options.maxProjects,
  });
  projects.load();
  const folders = new Folders({
    home: parts.home,
    dataDir: parts.dataDir,
    projectAt: (path) => projects.at(path)?.id,
    ...(options.reader ? { reader: options.reader } : {}),
    ...(options.clock ? { clock: options.clock } : {}),
  });
  return {
    ...directoryHandlers(directory),
    "folders.list": (params) => folders.list(params),
    "projects.add": async (params) => {
      const path = await folders.checkProjectFolder(params.path);
      // The directory changes before this returns, so a subscriber receives the change before
      // the reply.
      return { project: projects.add(path) };
    },
    "projects.rename": (params) => ({ project: projects.rename(params.id, params.name) }),
  };
}

/** The handlers of the methods that read only the directory. */
export function directoryHandlers(
  directory: Directory,
): Pick<Handlers, "ping" | "directory.subscribe"> {
  return {
    ping: () => ({}),
    "directory.subscribe": (params, call) => {
      const subscription = directory.subscribe(params.cursor, (change) =>
        call.sendEvent("directory.changed", change),
      );
      call.subscribe("directory", subscription.unsubscribe);
      return subscription.result;
    },
  };
}
