import { byeReason, describeEnd, protocolMajor, type ConnectionEnd } from "@whaleshark/protocol";

/*
  What the main process reports about its connection to the server, and how it turns each
  outcome of an attempt into a state. The page receives these states as plain data.
*/

/** The server's program, from its hello. */
export interface ServerApp {
  name: string;
  version: string;
}

/** A state without the socket path, which every state carries. */
export type StateBody =
  /** The first attempt, before any outcome. */
  | { state: "connecting" }
  /** Hellos exchanged and the majors match. */
  | {
      state: "connected";
      /** Grows by one with each connection. */
      connection: number;
      server: ServerApp;
      /** The server's protocol major. */
      protocol: number;
      /** The feature flags in use. */
      features: string[];
    }
  /** No file at the socket's path, or the connection was refused. */
  | { state: "not-running"; connectedBefore: boolean }
  /** The server's major differs from the app's. */
  | { state: "incompatible"; server: ServerApp; serverProtocol: number; appProtocol: number }
  /** Any other failure, with a message for people. */
  | { state: "unavailable"; message: string; connectedBefore: boolean };

export type ConnectionState = StateBody & {
  /** The socket's path, with the home folder shown as `~`. */
  socket: string;
};

/** How connecting to the socket failed, before any byte was exchanged. */
export interface ConnectFailure {
  /** The operating system's error code, such as `ENOENT`, when there is one. */
  code?: string;
  /**
    The reason, for people. It is shown only for `ENAMETOOLONG`, whose message the carrier
    writes with the socket's path as people see it.
  */
  message: string;
}

/** The state after an attempt that failed to connect. */
export function connectFailureState(
  failure: ConnectFailure,
  socket: string,
  connectedBefore: boolean,
): StateBody {
  const unavailable = (message: string): StateBody => ({
    state: "unavailable",
    message,
    connectedBefore,
  });
  switch (failure.code) {
    case "ENOENT":
    case "ECONNREFUSED":
      return { state: "not-running", connectedBefore };
    case "EACCES":
    case "EPERM":
      return unavailable(`Permission denied: this user cannot open ${socket} (${failure.code})`);
    case "ENOTSOCK":
      return unavailable(`${socket} is not a socket`);
    case "ENOTDIR":
      return unavailable(`A part of the path ${socket} is not a folder (ENOTDIR)`);
    case "ENAMETOOLONG":
      return unavailable(failure.message);
    default:
      // Only the code: the operating system's message names the socket's real path.
      return unavailable(
        failure.code
          ? `Cannot connect to ${socket} (${failure.code})`
          : `Cannot connect to ${socket}`,
      );
  }
}

/** The state after a connection that ended before its hellos were exchanged. */
export function endBeforeHelloState(
  end: ConnectionEnd,
  timedOut: boolean,
  connectedBefore: boolean,
): StateBody {
  const unavailable = (message: string): StateBody => ({
    state: "unavailable",
    message,
    connectedBefore,
  });
  if (timedOut) return unavailable("The server did not send its hello within 10 seconds");
  switch (end.kind) {
    case "incompatible":
      return {
        state: "incompatible",
        server: { name: end.serverHello.app.name, version: end.serverHello.app.version },
        serverProtocol: end.serverHello.protocol,
        appProtocol: protocolMajor,
      };
    case "bye":
      switch (end.bye.reason) {
        case byeReason.stopping:
          return { state: "not-running", connectedBefore };
        case byeReason.busy:
          return unavailable(`The server is busy: ${end.bye.message}`);
        case byeReason.protocolError:
          return unavailable(`The server reported a protocol error: ${end.bye.message}`);
        default:
          return unavailable(`The server closed the connection: ${end.bye.message}`);
      }
    case "protocol_error":
      return unavailable(describeEnd(end));
    case "closed":
      return unavailable("The server closed the connection before its hello");
  }
}

/** One line about a state for the log. It holds no message content from the protocol. */
export function describeState(state: ConnectionState): string {
  switch (state.state) {
    case "connecting":
      return `connecting to ${state.socket}`;
    case "connected":
      return `connected (connection ${state.connection}, ${state.server.name} ${state.server.version}, protocol ${state.protocol})`;
    case "not-running":
      return `no server is running at ${state.socket}`;
    case "incompatible":
      return `incompatible (${state.server.name} ${state.server.version} speaks protocol ${state.serverProtocol}, this app speaks protocol ${state.appProtocol})`;
    case "unavailable":
      return `unavailable: ${state.message}`;
  }
}
