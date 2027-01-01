import {
  maxTransfer,
  maxUploadTransfer,
  type Terminal,
  type FolderCommand,
  type MethodName,
  type Params,
  type Result,
} from "@whaleshark/protocol";
import type { DesktopServer } from "../desktop/server";
import { appFailures, failed, ok, type Outcome } from "../sessions";

export type Size = Pick<Terminal, "cols" | "rows">;
export type Snapshot = Pick<Result<"terminals.attach">, "offset" | "snapshotBytes">;
export type Frame = Uint8Array | Snapshot | null;
export type Change = Terminal | string | null;
export interface TerminalPort {
  list(): Promise<Outcome<Result<"terminals.list">>>;
  create(size: Size, command?: FolderCommand): Promise<Outcome<Result<"terminals.create">>>;
  watch(change: (event: Change) => void): () => void;
  attach(
    terminal: string,
    receive: (frame: Frame) => void,
    openPage?: (url: string) => void,
  ): {
    reply: Promise<Outcome<Result<"terminals.attach">>>;
    detach(): Promise<Outcome<unknown>>;
  };
  input(terminal: string, data: string, signal?: AbortSignal): Promise<Outcome<unknown>>;
  resize(terminal: string, size: Size): Promise<Outcome<Result<"terminals.resize">>>;
  close(terminal: string): Promise<Outcome<unknown>>;
}
export type TerminalSource = (machine: string, connection: number, session: string) => TerminalPort;

const numbers = new WeakMap<DesktopServer, number>();
const updateServer = "The server is too old to run terminals.";
function reserve(server: DesktopServer) {
  const transfer = (numbers.get(server) ?? maxUploadTransfer) + 1;
  if (transfer > maxTransfer) throw new Error("No more terminal transfers in this window.");
  numbers.set(server, transfer);
  return transfer;
}

export function createTerminalServerSource(server: DesktopServer): TerminalSource {
  const inputs = new Map<string, Promise<Outcome<unknown>>>();
  return (machine, connection, session) => {
    const target = { session };
    async function call<M extends `terminals.${string}` & MethodName>(
      method: M,
      params: Params<M>,
    ): Promise<Outcome<Result<M>>> {
      const reply = await server.request(method, params, { connection });
      if (reply.outcome === "failure") return failed(appFailures[reply.reason], reply.reason);
      if (reply.outcome === "error")
        return failed(
          reply.code === "unknown_method"
            ? updateServer
            : Array.from(reply.message).slice(0, 2000).join(""),
          reply.code,
        );
      if (reply.connection !== connection)
        return failed(appFailures.connection_lost, "connection_lost");
      return ok(reply.result);
    }
    return {
      list: () => call("terminals.list", { target, watch: true }),
      create: (size, command) =>
        call("terminals.create", {
          target,
          ...size,
          ...(command && { command: { name: command.name, line: command.line } }),
        }),
      close: (terminal) => call("terminals.close", { terminal }),
      async input(terminal, data, signal) {
        const key = JSON.stringify([machine, connection, terminal]);
        while (inputs.has(key)) await inputs.get(key);
        if (signal?.aborted) return failed("The terminal is detached.");
        const request = call("terminals.input", { terminal, data });
        inputs.set(key, request);
        try {
          return await request;
        } finally {
          inputs.delete(key);
        }
      },
      resize: (terminal, size) => call("terminals.resize", { terminal, ...size }),
      watch: (change) =>
        server.onEvent((event) => {
          if (event.kind === "invalid") return change(null);
          if (event.connection !== connection) return;
          if (event.name === "terminals.changed" && event.data.terminal.target.session === session)
            change(event.data.terminal);
          if (event.name === "terminals.removed") change(event.data.terminal);
        }),
      attach(terminal, receive, openPage) {
        if (!server.onData)
          return {
            reply: Promise.resolve(failed<never>(updateServer, "unknown_method")),
            detach: async () => ok({}),
          };
        const transfer = reserve(server);
        const stopData = server.onData((frame) => {
          if (frame.kind === "invalid") receive(null);
          else if (
            frame.machine === machine &&
            frame.connection === connection &&
            frame.transfer === transfer
          )
            receive(frame.bytes);
        });
        const stopEvents = server.onEvent((event) => {
          if (event.kind === "invalid") receive(null);
          else if (
            event.connection === connection &&
            event.name === "terminals.openPage" &&
            event.data.terminal === terminal &&
            event.data.transfer === transfer
          )
            openPage?.(event.data.url);
          else if (
            event.connection === connection &&
            event.name === "terminals.resync" &&
            event.data.transfer === transfer
          )
            receive(event.data);
        });
        return {
          reply: call("terminals.attach", { terminal, transfer }),
          detach() {
            stopData();
            stopEvents();
            return call("terminals.detach", { transfer });
          },
        };
      },
    };
  };
}
