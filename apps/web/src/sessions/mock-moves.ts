import { translateSenders } from "./whole-id";
import { startingMode } from "../permissions";
import { newKey } from "./message-key";
import { maxSessionMoves, sessionMoveTicketMs, type Result } from "@whaleshark/protocol";
import type { SessionSource } from "./data";
import { moving, type Session } from "./model";
import type { Computer, MockComputer } from "./mock-network";
import { failed, ok } from "./project-actions";
import { families } from "./subagents";

type Actions = Pick<
  SessionSource,
  "decideMove" | "inspectMove" | "expectMove" | "startMove" | "stopMove" | "reclaimMove"
>;
export function mockMoves(
  { network, id, name }: MockComputer,
  actions: Omit<Computer, "id" | "name">,
): Actions & { closeMoves: () => void } {
  const here = { id, name, ...actions };
  network.computers.set(id, here);
  const timers = new Map<string, ReturnType<typeof setInterval>>();
  const find = (key: string) => here.sessions().find((row) => row.id === key);
  const update = (row: Session, move: Session["move"]) => here.put([{ ...row, move }]);
  function inspect(row: Session): Result<"sessions.inspectMove"> {
    if (row.parent)
      return { state: "refused", reason: "subagent", message: "A subagent cannot move." };
    if (row.mission)
      return {
        state: "refused",
        reason: "mission",
        message: "This session belongs to a coordinator.",
      };
    if (row.startedOn)
      return {
        state: "refused",
        reason: "away",
        message: "Another computer asked for this session.",
      };
    if (row.state === "needs-you")
      return { state: "refused", reason: "question", message: "Answer the open question first." };
    if ((row.state === "working" && !row.moveProposal) || row.hold)
      return { state: "refused", reason: "turn", message: "Wait for the turn to finish." };
    if (moving(row))
      return { state: "refused", reason: "changing", message: "This session is moving." };
    if (timers.size >= maxSessionMoves)
      return { state: "refused", reason: "busy", message: "Two sessions are moving already." };
    if (
      families(here.sessions())
        .descendants.get(row.id)
        ?.some((s) => s.state === "working" || s.state === "needs-you" || s.hold)
    )
      return {
        state: "refused",
        reason: "subagent-running",
        message: "Wait for the subagent to finish.",
      };
    return {
      state: "ready",
      bytes: 2000000,
      repository: { bytes: 32000000, commits: 3, changed: 4, untracked: 1, ignored: 2 },
      stays: {
        terminals: 1,
        previews: 0,
        background: 0,
        sideChats: 0,
        guestLinks: 0,
        automations: row.automation ? 1 : 0,
      },
    };
  }
  function stop(key: string) {
    clearInterval(timers.get(key));
    timers.delete(key);
  }
  return {
    closeMoves() {
      for (const key of timers.keys()) stop(key);
      network.computers.delete(id);
      for (const [ticket, entry] of network.tickets)
        if (entry.to === here) network.tickets.delete(ticket);
    },
    inspectMove: async (key) => {
      const row = find(key);
      return row ? ok(inspect(row)) : failed("Session not found.");
    },
    expectMove: async (params) => {
      if (!here.projectExists(params.project))
        return ok({ state: "refused", reason: "project", message: "Add the folder first." });
      const agent = here.agents.find((a) => a.id === params.wanted.agent && a.state === "ready");
      const mode = agent?.modes
        ? startingMode(
            agent.modes.map((m) => m.mode),
            params.wanted.mode,
          )
        : params.wanted.mode;
      if (!agent || !mode)
        return ok({ state: "refused", reason: "agent", message: "Choose a ready agent." });
      const ticket = (newKey() + newKey()).replaceAll("-", "");
      const expires = Date.now() + sessionMoveTicketMs;
      const chosen = { ...params.wanted, mode };
      network.tickets.set(ticket, { params: { ...params, wanted: chosen }, to: here, expires });
      return ok({ state: "ready", ticket, expires, chosen });
    },
    decideMove: async ({ session, id, decision, computer }) => {
      const row = find(session);
      const offer = row?.moveProposal;
      if (
        !row ||
        !offer ||
        offer.id !== id ||
        (decision === "cancel") !== (offer.state === "accepted") ||
        (decision === "accept" && !computer)
      )
        return failed("This move is no longer available.");
      here.put([
        {
          ...row,
          moveProposal:
            decision === "accept" ? { ...offer, state: "accepted", computer } : undefined,
        },
      ]);
      return ok(undefined);
    },
    startMove: async ({ session, computer, ticket, code, proposal }) => {
      const row = find(session);
      const entry = network.tickets.get(ticket);
      if (
        !row ||
        row.state === "working" ||
        (proposal &&
          (row.moveProposal?.id !== proposal ||
            row.moveProposal.state !== "accepted" ||
            row.moveProposal.computer !== computer)) ||
        !entry ||
        !!entry.params.resume !== !!proposal ||
        entry.to.id !== computer ||
        entry.params.session !== session ||
        entry.params.computer !== id ||
        entry.params.code !== code ||
        entry.expires <= Date.now()
      )
        return failed("The invitation expired.");
      const check = inspect(row);
      if (check.state === "refused") return failed(check.message);
      if (code) {
        const separate = families(here.sessions())
          .descendants.get(session)
          ?.find(
            (child) =>
              child.worktree &&
              child.worktree.state !== "removed" &&
              child.worktree.branch !== row.worktree?.branch,
          );
        if (separate)
          return failed(
            `${separate.title || separate.id} has a separate worktree. Move without code.`,
          );
      }
      network.tickets.delete(ticket);
      const {
        to,
        params: { wanted, project },
      } = entry;
      const total = check.bytes + (code ? (check.repository?.bytes ?? 0) : 0);
      const target = { computer, name: to.name };
      update({ ...row, moveProposal: undefined }, { ...target, step: "packing", bytes: 0, total });
      let tick = 0;
      timers.set(
        session,
        setInterval(() => {
          const current = find(session);
          if (!current) return stop(session);
          tick++;
          if (tick <= 5)
            return update(current, {
              ...target,
              step: tick === 5 ? "unpacking" : "sending",
              bytes: (total * Math.min(tick, 4)) / 4,
              total,
            });
          stop(session);
          if (network.computers.get(computer) !== to)
            return update(current, {
              ...target,
              step: "failed",
              reason: "failed",
              message: to.name + " disconnected.",
            });
          const next = newKey();
          const keys = new Map([[session, next]]);
          const rows = [current, ...(families(here.sessions()).descendants.get(session) ?? [])];
          for (const child of rows.slice(1)) keys.set(child.id, newKey());
          const branch = code && row.worktree ? row.worktree.branch : "session-" + next.slice(0, 8);
          const { item, sender } = translateSenders((key) => keys.get(key) ?? key);
          const received = rows.map((original) => {
            const copy = here.copy(original);
            const moved = {
              ...original,
              id: keys.get(original.id)!,
              project,
              move: undefined,
              automation: undefined,
              schedule: undefined,
              wentBack: undefined,
              context: null,
              background: undefined,
              suggestion: undefined,
              parent: original.parent ? keys.get(original.parent) : null,
              startedBy: original.startedBy ? keys.get(original.startedBy) : null,
            };
            const arrived: Session =
              original === current
                ? {
                    ...moved,
                    fast: false,
                    ultracode: false,
                    ...wanted,
                    agentName: to.agents.find((a) => a.id === wanted.agent)!.name,
                    worktree: { branch, state: "ready" },
                  }
                : moved;
            to.receive({
              ...copy,
              row: arrived,
              items: copy.items.map(item),
              queue: copy.queue.map(sender),
            });
            return arrived;
          });
          const line = {
            kind: "session-move" as const,
            id: newKey(),
            time: Date.now(),
            code,
          };
          to.write(next, { ...line, direction: "from", computer: id, name, session });
          to.put(received);
          here.write(session, { ...line, direction: "to", ...target, session: next });
          update(current, { step: "done", ...target, session: next });
          here.archive(session);
        }, 800),
      );
      return ok(undefined);
    },
    stopMove: async (key) => {
      const row = find(key);
      if (!row || !timers.has(key) || !row.move) return failed("The move already ended.");
      stop(key);
      update(row, {
        step: "failed",
        reason: "stopped",
        message: "Move stopped.",
        computer: row.move.computer,
        name: row.move.name,
      });
      return ok(undefined);
    },
    reclaimMove: async (key) => {
      const row = find(key);
      if (row?.move?.step !== "unknown") return failed("The move already ended.");
      stop(key);
      update(row, undefined);
      return ok(undefined);
    },
  };
}
