import { linkedRoute } from "../hub";
import {
  sharedProjectsFeature,
  addressKey,
  readAddress,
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
  connected,
  splitId,
  translated,
} from "../sessions";

export function otherMachines(state: SourceState, session: Session) {
  const here = state.machines.find((m) => m.id === session.machine);
  return oncePerComputer(state.machines, connected).filter(
    (m) => m.id !== session.machine && (!here?.serverId || m.serverId !== here.serverId),
  );
}

function moveKey(project: Project) {
  if (project.sharedKey) return project.sharedKey;
  const address = project.address && readAddress(project.address);
  return address ? addressKey(address) : undefined;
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

  const key = moveKey(project);
  const folders = projects.filter(
    (p) =>
      p.machine === machine.id &&
      !p.withoutFolder &&
      !p.apart &&
      !project.apart &&
      (key
        ? moveKey(p) === key
        : !project.address && !p.address && !p.sharedKey && p.name === project.name),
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
  const clone =
    !folders.length &&
    project.address &&
    readAddress(project.address) &&
    hasFeature(machine.connection, sharedProjectsFeature)
      ? project.address
      : undefined;
  if (!folders.length && compareHistory && hasFeature(machine.connection, moveHistoryFeature)) {
    const candidates = projects.filter((p) => p.machine === machine.id && !p.withoutFolder);
    if (candidates.length) return { folders: candidates, manual: true, clone };
  }
  if (clone) return { folders, clone };
  if (!folders.length)
    return { reason: "Cloning unavailable. Add the folder manually.", action: "folder" as const };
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
  ticket: string,
  compareHistory = false,
  proposal?: string,
) {
  const failedHere = (why: string) => why + " The session is still here.";
  const target = splitId(params.project);
  if (!target) return failedHere("Folder unavailable.");
  const sender = source.forMachine?.(session.machine);
  const machines = source.getState()?.machines;
  if (
    !sender ||
    !machines?.some(
      (m) => m.id === session.machine && m.serverId === params.computer && connected(m),
    ) ||
    !machines.some((m) => m.id === target.machine && m.serverId === computer && connected(m))
  )
    return failedHere("A computer disconnected.");
  const result = await sender.startMove({
    session: session.id,
    computer,
    ticket,
    ...(compareHistory && { compareHistory }),
    ...(proposal && { proposal }),
    code: params.code,
  });
  if (result.ok) return;
  return mayHaveArrived(result.failure)
    ? "The computer didn’t confirm the move. Reconnect and check both computers before trying again."
    : failedHere(result.failure.message);
}
