import { methods, type McpServer, type McpSwitch, type Params } from "@whaleshark/protocol";
import { validMachine, type RequestOutcome } from "../desktop/server";
import { type ConnectionStatus, failed, ok, type Outcome } from "../sessions";
import { withoutStartup } from "./definition";

export { definition } from "./definition";

export interface Directory {
  servers: McpServer[];
  switches: McpSwitch[];
}

type Write =
  | "mcp.add"
  | "mcp.update"
  | "mcp.remove"
  | "mcp.setSecret"
  | "mcp.setSwitch"
  | "mcp.signOut";
export type Change = { [M in Write]: { method: M; params: Params<M> } }[Write];

export function forOlderServer(change: Change): Change {
  if (change.method === "mcp.add")
    return {
      method: change.method,
      params: { ...change.params, transport: withoutStartup(change.params.transport) },
    };
  if (change.method !== "mcp.update") return change;
  const { transport, ifUnchanged } = change.params;
  return {
    method: change.method,
    params: {
      ...change.params,
      ...(transport && { transport: withoutStartup(transport) }),
      ...(ifUnchanged?.transport && {
        ifUnchanged: { ...ifUnchanged, transport: withoutStartup(ifUnchanged.transport) },
      }),
    },
  };
}

export type Progress = "starting" | "confirming" | "waiting" | "exchanging";
export interface SignIn {
  method: "signIn";
  server: string;
  signal: AbortSignal;
  progress: (stage: Progress) => void;
}
export type Action = Change | SignIn;
export interface Target {
  connection: ConnectionStatus;
  directory: Directory;
}
export type Dispatch = (target: Target, action: Action) => Promise<Outcome<void>>;

export const stale = "Something changed in the meantime. Reload and look again.";
export const uncertain = "It is not certain that this worked. Check the list before you try again.";
export const unsupported = "The server on this connection is too old for this.";
export function outcome(method: Write, reply: RequestOutcome): Outcome<void> {
  if (reply.outcome === "result") return ok(undefined);
  if (reply.outcome === "failure") return failed(uncertain, "uncertain");
  if (reply.code === "unknown_method") return failed(unsupported, "unknown_method");
  if (method === "mcp.setSecret" && reply.code === "not_found")
    return failed("This server is no longer on this connection. Reload the list.");
  if (method === "mcp.setSecret")
    return failed("Could not change the key. Check the server and try again.");
  if (method === "mcp.signOut")
    return failed("Could not sign out. Check the saved server and try again.");
  if (reply.code === "conflict" && (method === "mcp.add" || method === "mcp.update"))
    return failed("That name is already in use. Choose a different server name.");
  if (reply.code === "not_found")
    return failed("The server, folder or agent no longer exists. Reload the list.");
  if (reply.code === "limit_reached" && method === "mcp.add")
    return failed("This connection already has 50 servers. Remove one before adding another.");
  if (reply.code === "limit_reached" && method === "mcp.setSwitch")
    return failed("This connection already has 1,000 choices. Set one back to Default first.");
  if (reply.code === "limit_reached")
    return failed("The list is full. Remove a server or set a choice back to Default.");
  return failed(
    Array.from(reply.message.slice(0, 4000)).slice(0, 2000).join("") ||
      "The server refused the change. Check the settings.",
  );
}

export interface Bridge {
  start: (machine: string, server: string) => Promise<unknown>;
  cancel(machine: string, server: string): void;
  onProgress(listen: (value: unknown) => void): () => void;
}

export function readSignIn(value: unknown) {
  const api = value as Partial<Bridge> | undefined;
  if (
    typeof api?.start === "function" &&
    typeof api.cancel === "function" &&
    typeof api.onProgress === "function"
  )
    return api as Bridge;
}

export async function signIn(api: Bridge, machine: string, action: SignIn): Promise<Outcome<void>> {
  const { server, signal, progress } = action;
  if (
    signal.aborted ||
    !validMachine(machine) ||
    !methods["mcp.signOut"].params.safeParse({ server }).success
  )
    return failed(stale);
  const cancel = () => {
    off();
    api.cancel(machine, server);
  };
  const off = api.onProgress((value) => {
    if (!value || typeof value !== "object" || signal.aborted) return;
    const event = value as Record<string, unknown>;
    const stage = event.stage;
    if (
      event.machine === machine &&
      event.server === server &&
      (stage === "starting" ||
        stage === "confirming" ||
        stage === "waiting" ||
        stage === "exchanging")
    )
      progress(stage);
  });
  signal.addEventListener("abort", cancel, { once: true });
  try {
    const result = await api.start(machine, server);
    if (signal.aborted || result === "cancelled") return failed("Sign-in cancelled or refused.");
    switch (result) {
      case "signed_in":
        return ok(undefined);
      case "timed_out":
        return failed("Sign-in expired. Start again.");
      case "limit_reached":
        return failed("Four sign-ins are in progress. Finish one first.");
      case "unknown_method":
        return failed(unsupported, "unknown_method");
      case "authentication_failed":
        return failed("Sign-in was refused or failed.");
      case "issuer_missing":
        return failed(
          "The answer did not say which sign-in page it came from, so it was not used. Sign in again.",
        );
      default:
        return failed("Sign-in failed. Try again.");
    }
  } finally {
    signal.removeEventListener("abort", cancel);
    if (!signal.aborted) off();
  }
}
