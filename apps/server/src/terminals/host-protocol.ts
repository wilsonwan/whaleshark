import {
  installedShellSchema,
  type InstalledShell,
  decodeDataBody,
  encodeDataFrame,
  encodeFrame,
  FrameDecoder,
  frameKind,
  maxFrameLength,
  maxTerminalCols,
  maxTerminalRows,
  maxTerminals,
  minTerminalCols,
  minTerminalRows,
  preamble,
  terminalIdSchema,
  terminalSchema,
  folderCommandSchema,
  jobNameSchema,
  terminalTargetSchema,
  type Terminal,
  type TerminalStartedBy,
} from "@whaleshark/protocol";

/**
 * The `hello` and `stop` messages keep their shape in every version, so that a server can always
 * stop a host of another.
 */
export const hostProtocol = 1;

export const terminalVariable = "WHALESHARK_TERMINAL";
export const terminalLaunchVariable = "WHALESHARK_TERMINAL_LAUNCH";
export const terminalsSocketName = "terminals.sock";
/** The most lines a read gives: the scrollback the host keeps. */
export const maxReadLines = 1000;
export const maxJobsPerSession = 4;
export const terminalsLogName = "terminals.log";

/** A terminal as the host keeps it: the package's terminal, and the number its output frames carry. */
export type HostTerminal = Terminal & {
  number: number;
  shellPid?: number;
  shellExecutable?: string;
  exitedAt?: number;
  launchMark?: string;
};

export type TerminalSize = { cols: number; rows: number };

export type HostRequest =
  | {
      op: "create";
      target: Terminal["target"];
      name: string;
      job?: string;
      command?: Terminal["command"];
      folder: string;
      shell: string;
      windowsShell?: InstalledShell;
      warning?: string;
      env: Record<string, string>;
      cols: number;
      rows: number;
      startedBy: TerminalStartedBy;
    }
  | { op: "input"; terminal: string; data: string; from: TerminalStartedBy }
  | { op: "resize"; terminal: string; cols: number; rows: number }
  | { op: "close"; terminal: string }
  | { op: "snapshot"; terminal: string }
  | { op: "read"; terminal: string; lines: number; joined?: boolean };

export type HostOp = HostRequest["op"];

export interface ReadResult {
  /** The last lines of the scrollback and the screen together, without trailing spaces. */
  lines: string[];
  /** The cursor's place on the screen, from 0. */
  cursor: { row: number; col: number };
  alternate: boolean;
  offset: number;
}

export interface HostResults {
  create: { terminal: HostTerminal };
  input: { terminal: HostTerminal };
  resize: { terminal: HostTerminal };
  close: Record<string, never>;
  /** The snapshot's bytes in base64, as they stand after `offset` bytes of output. */
  snapshot: { offset: number; snapshot: string };
  read: ReadResult;
}

export type ServerMessage =
  | { type: "hello"; hostProtocol: number }
  | { type: "stop" }
  | { type: "cancelJob"; id: number }
  | ({ type: "request"; id: number } & HostRequest)
  | { type: "ack"; number: number; bytes: number };

export type HostError = { code: string; message: string };

export type HostMessage =
  | {
      type: "hello";
      hostProtocol: number;
      pid: number;
      jobs?: boolean;
      commands?: boolean;
      windowsShell?: boolean;
      terminals: HostTerminal[];
    }
  | { type: "reply"; id: number; result: unknown }
  | { type: "reply"; id: number; error: HostError }
  /** A terminal changed on its own: a new title, or the shell exited. */
  | { type: "changed"; terminal: HostTerminal };

export type HostRead =
  | { kind: "message"; value: Record<string, unknown> }
  | { kind: "output"; number: number; data: Uint8Array }
  | { kind: "error"; problem: string }
  | undefined;

/** Reads one side of the stream between the server and its host: the preamble, then frames. */
export class HostReader {
  #decoder = new FrameDecoder(maxFrameLength);
  #failed: HostRead;

  push(bytes: Uint8Array): void {
    this.#decoder.push(bytes);
  }

  next(): HostRead {
    if (this.#failed) return this.#failed;
    for (;;) {
      const result = this.#decoder.next();
      if (result === undefined) return undefined;
      if ("error" in result) return this.#fail(`the stream broke: ${result.error.kind}`);
      const { kind, body } = result.frame;
      if (kind === frameKind.data) {
        const data = decodeDataBody(body);
        if (data === undefined) return this.#fail("an output frame is invalid");
        return { kind: "output", number: data.transfer, data: data.data };
      }
      if (kind !== frameKind.message) continue;
      let value: unknown;
      try {
        value = JSON.parse(textDecoder.decode(body));
      } catch {
        return this.#fail("a message is not JSON");
      }
      if (!isRecord(value)) return this.#fail("a message is not an object");
      return { kind: "message", value };
    }
  }

  #fail(problem: string): HostRead {
    this.#failed = { kind: "error", problem };
    return this.#failed;
  }
}

const textDecoder = new TextDecoder("utf-8", { fatal: true });
const textEncoder = new TextEncoder();

export function encodeHostMessage(message: ServerMessage | HostMessage): Uint8Array {
  return encodeFrame(frameKind.message, textEncoder.encode(JSON.stringify(message)));
}

export function encodeOutput(number: number, data: Uint8Array): Uint8Array {
  return encodeDataFrame(number, data);
}

export { preamble };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isCount(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0;
}

function isNumber(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 1 && (value as number) <= 0xffff_ffff;
}

function isSize(value: Record<string, unknown>): boolean {
  const { cols, rows } = value;
  return (
    Number.isInteger(cols) &&
    Number.isInteger(rows) &&
    (cols as number) >= minTerminalCols &&
    (cols as number) <= maxTerminalCols &&
    (rows as number) >= minTerminalRows &&
    (rows as number) <= maxTerminalRows
  );
}

function isId(value: unknown): value is string {
  return terminalIdSchema.safeParse(value).success;
}

function isStartedBy(value: unknown): value is TerminalStartedBy {
  return value === "user" || value === "agent";
}

function isEnvironment(value: unknown): value is Record<string, string> {
  return isRecord(value) && Object.values(value).every((entry) => typeof entry === "string");
}

export function parseHostTerminal(value: unknown): HostTerminal | undefined {
  if (!isRecord(value) || !isNumber(value.number)) return undefined;
  const parsed = terminalSchema.safeParse(value);
  return parsed.success
    ? {
        ...parsed.data,
        number: value.number,
        ...(isNumber(value.shellPid) && { shellPid: value.shellPid }),
        ...(typeof value.shellExecutable === "string" && {
          shellExecutable: value.shellExecutable,
        }),
        ...(typeof value.launchMark === "string" &&
          /^[A-Za-z0-9_-]{32}$/.test(value.launchMark) && { launchMark: value.launchMark }),
        ...(isCount(value.exitedAt) && { exitedAt: value.exitedAt }),
      }
    : undefined;
}

function parseRequest(value: Record<string, unknown>): HostRequest | undefined {
  switch (value.op) {
    case "create": {
      const target = terminalTargetSchema.safeParse(value.target);
      const command = folderCommandSchema.optional().safeParse(value.command);
      const windowsShell = installedShellSchema.optional().safeParse(value.windowsShell);
      const { name, folder, shell, env, startedBy } = value;
      if (
        !target.success ||
        !command.success ||
        (command.data &&
          (!target.data.session || startedBy !== "user" || value.job !== undefined)) ||
        (value.job !== undefined &&
          (!target.data.session || !jobNameSchema.safeParse(value.job).success)) ||
        typeof name !== "string" ||
        typeof folder !== "string" ||
        !windowsShell.success ||
        typeof shell !== "string" ||
        !isEnvironment(env) ||
        !isStartedBy(startedBy) ||
        !isSize(value)
      ) {
        return undefined;
      }
      return {
        op: "create",
        target: target.data,
        ...(command.data && { command: command.data }),
        ...(typeof value.job === "string" && { job: value.job }),
        name,
        folder,
        shell,
        env,
        ...(windowsShell.data && { windowsShell: windowsShell.data }),
        ...(typeof value.warning === "string" && { warning: value.warning }),
        cols: value.cols as number,
        rows: value.rows as number,
        startedBy,
      };
    }
    case "input":
      return isId(value.terminal) && typeof value.data === "string" && isStartedBy(value.from)
        ? { op: "input", terminal: value.terminal, data: value.data, from: value.from }
        : undefined;
    case "resize":
      return isId(value.terminal) && isSize(value)
        ? {
            op: "resize",
            terminal: value.terminal,
            cols: value.cols as number,
            rows: value.rows as number,
          }
        : undefined;
    case "close":
    case "snapshot":
      return isId(value.terminal) ? { op: value.op, terminal: value.terminal } : undefined;
    case "read":
      return isId(value.terminal) && Number.isInteger(value.lines)
        ? {
            op: "read",
            terminal: value.terminal,
            lines: value.lines as number,
            ...(value.joined === true && { joined: true }),
          }
        : undefined;
    default:
      return undefined;
  }
}

/** Reads a message the server sent, or undefined when it is not one. */
export function parseServerMessage(value: Record<string, unknown>): ServerMessage | undefined {
  switch (value.type) {
    case "hello":
      return Number.isSafeInteger(value.hostProtocol)
        ? { type: "hello", hostProtocol: value.hostProtocol as number }
        : undefined;
    case "cancelJob":
      return isCount(value.id) ? { type: "cancelJob", id: value.id } : undefined;
    case "stop":
      return { type: "stop" };
    case "ack":
      return isNumber(value.number) && isCount(value.bytes)
        ? { type: "ack", number: value.number, bytes: value.bytes }
        : undefined;
    case "request": {
      if (!isCount(value.id)) return undefined;
      const request = parseRequest(value);
      return request && { type: "request", id: value.id, ...request };
    }
    default:
      return undefined;
  }
}

/** Reads the `hostProtocol` of a host's hello, which every version sends the same way. */
export function helloProtocol(value: Record<string, unknown>): number | undefined {
  return value.type === "hello" && Number.isSafeInteger(value.hostProtocol)
    ? (value.hostProtocol as number)
    : undefined;
}

/** Reads a message a host of this version sent, or undefined when it is not one. */
export function parseHostMessage(value: Record<string, unknown>): HostMessage | undefined {
  switch (value.type) {
    case "hello": {
      const { hostProtocol: version, pid, terminals } = value;
      if (!Number.isSafeInteger(version) || !isCount(pid) || !Array.isArray(terminals)) {
        return undefined;
      }
      if (terminals.length > maxTerminals) return undefined;
      const parsed = terminals.map(parseHostTerminal);
      if (parsed.some((terminal) => terminal === undefined)) return undefined;
      return {
        type: "hello",
        hostProtocol: version as number,
        pid,
        ...(value.commands === true && { commands: true }),
        ...(value.windowsShell === true && { windowsShell: true }),
        ...(value.jobs === true && { jobs: true }),
        terminals: parsed as HostTerminal[],
      };
    }
    case "reply": {
      if (!isCount(value.id)) return undefined;
      const { error } = value;
      if (error === undefined) return { type: "reply", id: value.id, result: value.result };
      if (!isRecord(error) || typeof error.code !== "string" || typeof error.message !== "string") {
        return undefined;
      }
      return { type: "reply", id: value.id, error: { code: error.code, message: error.message } };
    }
    case "changed": {
      const terminal = parseHostTerminal(value.terminal);
      return terminal && { type: "changed", terminal };
    }
    default:
      return undefined;
  }
}

export function parseReadResult(value: unknown): ReadResult | undefined {
  if (!isRecord(value) || !isRecord(value.cursor)) return undefined;
  const { lines, alternate, offset } = value;
  const { row, col } = value.cursor;
  if (
    !Array.isArray(lines) ||
    !lines.every((line) => typeof line === "string") ||
    typeof alternate !== "boolean" ||
    !isCount(offset) ||
    !isCount(row) ||
    !isCount(col)
  ) {
    return undefined;
  }
  return { lines, cursor: { row, col }, alternate, offset };
}

export function parseSnapshotResult(value: unknown): HostResults["snapshot"] | undefined {
  if (!isRecord(value) || !isCount(value.offset) || typeof value.snapshot !== "string") {
    return undefined;
  }
  return { offset: value.offset, snapshot: value.snapshot };
}
