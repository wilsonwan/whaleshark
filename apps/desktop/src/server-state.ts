import { byeReason, describeEnd, protocolMajor, type ConnectionEnd } from "@whaleshark/protocol";
import { oneLine } from "./ssh/text";

export interface ServerApp {
  name: string;
  version: string;
}

export type StateBody =
  /**
   * The first attempt, before any outcome. `starting`: a server was just installed or replaced
   * there and does not answer yet.
   */
  | { state: "connecting"; starting?: true }
  /** Hellos exchanged and the majors match. */
  | {
      state: "connected";
      /** Unique across all the app's machines. Later connections have higher numbers. */
      connection: number;
      server: ServerApp;
      /** The server's protocol major. */
      protocol: number;
      features: string[];
      /**
       * How far the server's clock is ahead of this computer's, in milliseconds, and negative when it
       * is behind. Absent from an older server.
       */
      clockAhead?: number;
      /**
       * Set once this connection dropped an event, or left out a directory entity, that this app
       * cannot read, as from a newer server. A later connection starts without it.
       */
      dropped?: true;
      /** The computer did not answer at its address, so the hub leads to it. */
      throughHub?: true;
      forwardByServer?: true;
    }
  /** No file at the socket's path, or the connection was refused. */
  | { state: "not-running"; connectedBefore: boolean }
  /** The server's major differs from the app's. */
  | { state: "incompatible"; server: ServerApp; serverProtocol: number; appProtocol: number }
  /**
   * Any other failure, with a message for people. `isOffline`: nothing answered several times, so no
   * attempt follows by itself.
   */
  | { state: "unavailable"; message: string; connectedBefore: boolean; isOffline?: true }
  /** No attempt is made until the person asks for one. */
  | {
      state: "needs-person";
      /** `not-listed`: it is another computer than the one on the person's list. */
      reason: "auth" | "host-key-unknown" | "host-key-changed" | "not-listed";
      message: string;
      /** The computer takes no password, only keys, and knows none of this computer's. */
      keysOnly?: true;
      pairingEnded?: true;
    }
  /**
   * `old`: the server there cannot `attach`. `no-linux`: Windows has no Linux system to run it in.
   * `no-systemd`: that Linux system does not run systemd, which the server needs.
   */
  | { state: "not-installed"; reason: "missing" | "old" | "no-linux" | "no-systemd" };

export type ConnectionState = StateBody & {
  /** The socket's path, with the home folder shown as `~`; `ssh://[user@]host[:port]` for SSH. */
  socket: string;
  /** `local` for this computer, else the saved connection's id. */
  machine: string;
};

export const localMachine = "local";
/** Until its server gives a name. */
export const localName = "This computer";

export type FailureOutcome =
  | Extract<StateBody, { state: "needs-person" | "not-installed" }>
  | { state: "unavailable"; message: string }
  | { state: "not-running" };

/** How connecting to the socket failed, before any byte was exchanged. */
export interface ConnectFailure {
  /** The operating system's error code, such as `ENOENT`, when there is one. */
  code?: string;
  /**
    The reason, for people. It is shown only for `ENAMETOOLONG`, whose message the carrier
    writes with the socket's path as people see it.
  */
  message: string;
  /** Decides over `code`. */
  outcome?: FailureOutcome;
  /** Nothing at all answered, as when the computer is off. */
  isSilent?: boolean;
}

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
  const { outcome } = failure;
  if (outcome) {
    return outcome.state === "unavailable" || outcome.state === "not-running"
      ? { ...outcome, connectedBefore }
      : outcome;
  }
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

export function endBeforeHelloState(
  end: ConnectionEnd,
  timedOut: boolean,
  connectedBefore: boolean,
  noHelloMessage = "The server did not send its hello within 10 seconds",
): StateBody {
  const unavailable = (message: string): StateBody => ({
    state: "unavailable",
    message,
    connectedBefore,
  });
  if (timedOut) return unavailable(noHelloMessage);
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
  return oneLine(describe(state));
}

function describe(state: ConnectionState): string {
  switch (state.state) {
    case "connecting":
      return state.starting
        ? `the server at ${state.socket} is starting`
        : `connecting to ${state.socket}`;
    case "connected":
      return `connected (connection ${state.connection}, ${state.server.name} ${state.server.version}, protocol ${state.protocol}${state.throughHub ? ", through the hub" : ""}${state.dropped ? ", with values this app cannot read" : ""})`;
    case "not-running":
      return `no server is running at ${state.socket}`;
    case "incompatible":
      return `incompatible (${state.server.name} ${state.server.version} speaks protocol ${state.serverProtocol}, this app speaks protocol ${state.appProtocol})`;
    case "unavailable":
      if (state.isOffline) return "offline, so the app stops trying";
      return state.machine === localMachine ? `unavailable: ${state.message}` : "unavailable";
    case "needs-person":
      return `needs the person (${state.reason})`;
    case "not-installed":
      return `no usable server is installed (${state.reason})`;
  }
}
