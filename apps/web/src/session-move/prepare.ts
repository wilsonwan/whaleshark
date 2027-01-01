import {
  addressKey,
  readAddress,
  moveProposalsFeature,
  moveSettingsFeature,
  maxSessionMoveBytes,
  type Params,
  type Result,
} from "@whaleshark/protocol";
import { agentRunning, connected, hasFeature, type Session, type SessionSource } from "../sessions";
import { beginMove } from "./move";

type Offer = Params<"sessions.expectMove">;
type Ticket = Extract<Result<"sessions.expectMove">, { state: "ready" }>;
export interface Preparation {
  receiver: SessionSource;
  session: Session;
  computer: string;
  offer: Offer;
  invitation?: Ticket;
  address?: string;
  manual?: boolean;
}

function waitForChange(
  source: SessionSource,
  target: SessionSource,
  signal: AbortSignal,
  read: () => string | undefined,
) {
  return new Promise<string>((resolve, reject) => {
    const stop = source.subscribe(check);
    const clones = target.subscribeClones(check);
    signal.addEventListener("abort", check);
    function check() {
      try {
        signal.throwIfAborted();
        const value = read();
        if (!value) return;
        resolve(value);
      } catch (error) {
        reject(error);
      }
      stop();
      clones();
      signal.removeEventListener("abort", check);
    }
    check();
  });
}

export async function bringFolder(
  target: SessionSource,
  address: string,
  source: SessionSource,
  signal: AbortSignal,
  status: (message: string) => void,
  check: () => void,
) {
  const parsed = readAddress(address);
  const running = target.getClones().clones.find((job) => {
    const url = readAddress(job.url);
    return parsed && url && job.state === "running" && addressKey(url) === addressKey(parsed);
  });
  status("Cloning " + address + "…");
  const reply = running
    ? { ok: true as const, value: { clone: running.id } }
    : await target.bringProject({ address });
  check();
  if (!reply.ok) throw new Error("Couldn’t add the folder. " + reply.failure.message);
  const result = reply.value;
  if ("project" in result) return result.project;
  let listed = false;
  return waitForChange(source, target, signal, () => {
    check();
    const { clones, failure } = target.getClones();
    if (failure) throw new Error("Couldn’t check the clone. " + failure.message);
    const clone = clones.find((c) => c.id === result.clone);
    if (!clone) {
      if (listed)
        throw new Error(
          "The clone is no longer listed. Check the destination folder and try again.",
        );
      return;
    }
    listed = true;
    if (clone.state === "done") return clone.project;
    if (clone.state !== "running")
      throw new Error("Cloning failed. " + (clone.message ?? "The clone was cancelled."));
    status(
      "Cloning " +
        address +
        " · " +
        clone.phase +
        (clone.percent === null ? "" : " " + clone.percent + "%"),
    );
  });
}

function settings(choice: Offer["wanted"]) {
  return [
    choice.agent,
    choice.mode,
    choice.model,
    choice.thinkingLevel,
    !!choice.fast,
    !!choice.ultracode,
  ];
}
function options({ chosen, children }: Pick<Ticket, "chosen" | "children">) {
  return JSON.stringify([
    settings(chosen),
    children?.map((child) => [child.id, settings(child)]) ?? [],
  ]);
}

export async function prepareMove(
  source: SessionSource,
  plan: Preparation,
  signal: AbortSignal,
  status: (message: string) => void,
) {
  const { session, computer, offer, receiver, invitation, address } = plan;
  const { id, moveProposal: proposal } = session;
  function current(accepting = false) {
    signal.throwIfAborted();
    const state = source.getState();
    const row = state?.sessions.find((s) => s.id === id);
    const there = state?.machines.find((m) => m.serverId === computer && connected(m));
    const here = state?.machines.find(
      (m) => m.id === session.machine && m.serverId === offer.computer && connected(m),
    );
    if (
      !row ||
      !here ||
      !there ||
      (proposal &&
        (!hasFeature(here.connection, moveProposalsFeature) ||
          !hasFeature(there.connection, moveProposalsFeature)))
    )
      throw new Error("Reconnect both computers and review the move again.");
    if (
      proposal &&
      (row.moveProposal?.id !== proposal.id ||
        (!(accepting && row.moveProposal.state === "offered") &&
          (row.moveProposal.state !== "accepted" || row.moveProposal.computer !== computer)))
    )
      throw new Error("The move is no longer approved.");
    if (
      row.agent !== session.agent ||
      row.mode !== session.mode ||
      row.model !== session.model ||
      row.thinkingLevel !== session.thinkingLevel ||
      row.fast !== session.fast ||
      row.ultracode !== session.ultracode ||
      row.project !== session.project
    )
      throw new Error("Session settings changed. Review the move again.");
    return { row, connection: there.connection };
  }
  if (proposal?.state === "offered") {
    const decision = await source.decideMove({
      session: id,
      id: proposal.id,
      computer,
      decision: "accept",
    });
    if (!decision.ok) throw new Error(decision.failure.message);
    if (current(true).row.moveProposal?.state === "offered")
      await waitForChange(source, receiver, signal, () =>
        current(true).row.moveProposal?.state === "accepted" ? "accepted" : undefined,
      );
  }
  if (agentRunning(current().row)) {
    status("Waiting for the answer to finish…");
    await waitForChange(source, receiver, signal, () =>
      agentRunning(current().row) ? undefined : "ready",
    );
  }
  const project = address
    ? await bringFolder(receiver, address, source, signal, status, current)
    : offer.project;
  current();
  status("Checking the session and destination…");
  const inspected = await source.inspectMove(id);
  if (!inspected.ok) throw new Error(inspected.failure.message);
  const info = inspected.value;
  if (info.state === "refused") throw new Error(info.message);
  if (info.bytes > maxSessionMoveBytes) throw new Error("The conversation exceeds 1 GB.");
  if (offer.code && (!info.repository || info.repository.problem))
    throw new Error("The code changed. Review the move again.");
  const { connection } = current();
  const params = {
    ...offer,
    project,
    bytes: info.bytes,
    children: hasFeature(connection, moveSettingsFeature) ? info.children : undefined,
  };
  const result = await receiver.expectMove(params);
  if (!result.ok) throw new Error("Couldn’t check the destination. " + result.failure.message);
  const ticket = result.value;
  if (ticket.state === "refused") throw new Error(ticket.message);
  const latest = current().connection;
  const ahead =
    latest.source === "server" && latest.state.state === "connected"
      ? (latest.state.clockAhead ?? 0)
      : 0;
  if (Date.now() + ahead >= ticket.expires) throw new Error("The invitation expired. Try again.");
  if (options(ticket) !== options(invitation ?? { chosen: offer.wanted, children: offer.children }))
    throw new Error("Destination settings changed. Review the move again.");
  return () =>
    beginMove(source, session, computer, params, ticket.ticket, plan.manual, proposal?.id);
}
