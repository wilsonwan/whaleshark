import { linkedRoute } from "../hub";
import {
  sessionMoveFeature,
  moveHistoryFeature,
  type ComputerLinks,
  type Params,
  type Result,
} from "@whaleshark/protocol";
import { connectionTo, oncePerComputer } from "../machines";
import {
  type SessionSource,
  type SourceMachine,
  type SourceState,
  type Session,
  type Project,
  mayHaveArrived,
  hasFeature,
  ready,
  splitId,
  translated,
} from "../sessions";

export const connected = (machine: SourceMachine) => ready(machine.connection);
export function otherMachines(state: SourceState, session: Session) {
  const here = state.machines.find((m) => m.id === session.machine);
  return oncePerComputer(state.machines, connected).filter(
    (m) => m.id !== session.machine && (!here?.serverId || m.serverId !== here.serverId),
  );
}
export function destination(
  here: string,
  machine: SourceMachine,
  project: Project,
  projects: readonly Project[],
  links: ReadonlyMap<string, ComputerLinks> | undefined,
  sample: boolean,
  compareHistory = false,
) {
  const there = machine.serverId;
  const from = links?.get(here);
  const to = there ? links?.get(there) : undefined;

  const folders = projects.filter(
    (p) =>
      p.machine === machine.id &&
      !p.withoutFolder &&
      !p.apart &&
      !project.apart &&
      (project.sharedKey
        ? p.sharedKey === project.sharedKey
        : !p.sharedKey && p.address === project.address && p.name === project.name),
  );
  if (!connected(machine)) return { reason: "Not connected" };
  if (!there || !hasFeature(machine.connection, sessionMoveFeature))
    return { reason: "Update Whaleshark" };
  if (!sample) {
    const link = linkedRoute(from, to, { uses: here, takes: there });
    if (!from?.uses || !to || !to.takes || !link)
      return { reason: "Not linked", action: "link" as const };
    if (link.state !== "open" || to.closed)
      return { reason: to.closed || "Link unavailable", action: "link" as const };
  }
  if (!folders.length && compareHistory && hasFeature(machine.connection, moveHistoryFeature)) {
    const candidates = projects.filter((p) => p.machine === machine.id && !p.withoutFolder);
    if (candidates.length) return { folders: candidates, manual: true };
  }
  if (!folders.length) return { reason: "Folder missing", action: "folder" as const };
  return { folders };
}

export type Inspection = Extract<Result<"sessions.inspectMove">, { state: "ready" }>;
export function moveTarget(state: SourceState, computer: string, session: string) {
  const machine = connectionTo(computer, state.machines, connected);
  if (machine && connected(machine)) return { machine, id: translated(machine.id).key(session) };
}

export async function beginMove(
  source: SessionSource,
  session: Session,
  computer: string,
  params: Params<"sessions.expectMove">,
  compareHistory = false,
) {
  const failedHere = (why: string) => why + " The session is still here.";
  const target = splitId(params.project);
  if (!target) return failedHere("Folder unavailable.");
  const receiver = source.forMachine?.(target.machine);
  const sender = source.forMachine?.(session.machine);
  const available = () => {
    const machines = source.getState()?.machines;
    return (
      machines?.some(
        (m) => m.id === session.machine && m.serverId === params.computer && connected(m),
      ) && machines.some((m) => m.id === target.machine && m.serverId === computer && connected(m))
    );
  };
  if (!receiver || !sender || !available()) return failedHere("A computer disconnected.");
  const expected = await receiver.expectMove(params);
  if (!expected.ok) return failedHere(expected.failure.message);
  if (expected.value.state === "refused") return failedHere(expected.value.message);
  if (!available()) return failedHere("A computer disconnected.");
  const result = await sender.startMove({
    session: session.id,
    computer,
    ticket: expected.value.ticket,
    ...(compareHistory && { compareHistory }),
    code: params.code,
  });
  if (result.ok) return;
  return mayHaveArrived(result.failure)
    ? "The computer didn’t confirm the move. Reconnect and check both computers before trying again."
    : failedHere(result.failure.message);
}
