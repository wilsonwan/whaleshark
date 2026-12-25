import type { MethodName, Params, Result } from "@whaleshark/protocol";
import type { DesktopServer } from "../desktop";

/** Why a computer could not join, and a command that helps. */
export interface JoinProblem {
  message: string;
  command?: string;
}

/** Neither a result nor a problem when the connection ended meanwhile. */
export type Reply<M extends MethodName> = { result: Result<M> } | { problem?: JoinProblem };

const unreadable: JoinProblem = {
  message: "The answer could not be read. Update Whaleshark there.",
};
const late: JoinProblem = { message: "There was no answer in time." };

/** Asks over one connection. The answer of a later one does not count. */
export async function askOver<M extends MethodName>(
  { server, connection }: { server: DesktopServer; connection: number },
  method: M,
  params: Params<M>,
  timeoutMs?: number,
): Promise<Reply<M>> {
  const outcome = await server.request(method, params, {
    connection,
    ...(timeoutMs !== undefined && { timeoutMs }),
  });
  if (outcome.outcome === "result")
    return outcome.connection === connection ? { result: outcome.result } : {};
  if (outcome.outcome === "error") return { problem: { message: outcome.message } };
  if (outcome.reason === "timeout") return { problem: late };
  return outcome.reason === "invalid" ? { problem: unreadable } : {};
}
