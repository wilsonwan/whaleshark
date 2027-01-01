import type { Session, SessionHold, SessionLine, SessionState } from "@whaleshark/protocol";
import type { OpenRequest } from "./requests.ts";
import type { SessionRecord } from "./session-store.ts";
import { limitWait } from "./usage/continuations.ts";

export function session(
  record: SessionRecord,
  oldest: OpenRequest | undefined,
  queued: number,
  hold?: SessionHold,
  suggestion?: string,
  line: SessionLine | null = null,
): Session {
  return {
    id: record.id,
    data: {
      project: record.project,
      agent: record.agent,
      ...(record.comparison && { comparison: record.comparison }),
      ...(record.earlierAgents && { earlierAgents: [...record.earlierAgents] }),
      title: record.title,
      startedBy: record.startedBy ?? null,
      ...(record.schedule && { schedule: record.schedule }),
      ...(record.kept && { kept: true }),
      ...((record.parent || !record.pullRequest) && { parent: record.parent ?? null }),
      state: hold !== undefined && !turnRuns(record.state) ? "working" : record.state,
      created: record.created,
      lastActivity: record.lastActivity,
      mode: record.mode,
      model: record.model,
      thinkingLevel: record.thinkingLevel,
      ...((record.agent === "claudecode" || record.agent === "pi") &&
        record.fast && { fast: true }),
      ...(record.agent === "copilot" && {
        contextTier: record.contextTier ?? null,
        copilotAgent: record.copilotAgent ?? null,
      }),
      ...(record.ultracode && { ultracode: true }),
      context: record.context,
      ...(record.plan && { plan: [...record.plan] }),
      ...(suggestion !== undefined &&
        oldest === undefined &&
        hold === undefined &&
        !turnRuns(record.state) && { suggestion }),
      request:
        oldest === undefined
          ? null
          : { id: oldest.id, kind: oldest.kind, at: oldest.at, seq: oldest.seq },
      line,
      queue: { count: queued, version: record.queueVersion },
      hold: hold === undefined ? null : { reason: hold.reason, until: hold.until },
      unread: record.unread !== null,
      ...(record.unread && { unreadRevision: record.unread.seq }),
      pinnedAt: record.archivedAt === null ? record.pinnedAt : null,
      ...(record.neverAutoArchive && { neverAutoArchive: true }),
      snoozedUntil: record.snoozedUntil,
      ...(record.wokeAt !== undefined &&
        record.wokeAt >= record.lastActivity &&
        record.snoozedUntil === null &&
        record.archivedAt === null && { wokeAt: record.wokeAt }),
      ...((limitWait(record) || !record.pullRequest) && { limitWait: limitWait(record) }),
      ...((record.archivedAt !== null || !record.pullRequest) && { archivedAt: record.archivedAt }),
      pullRequest: record.pullRequest,
      ...(record.search && { search: record.search }),
      ...(record.links && { links: record.links }),
      worktree:
        record.worktree === null
          ? null
          : {
              branch: record.worktree.branch,
              state: record.worktree.state,
              ...(record.worktree.cleaned && { cleaned: true as const }),
            },
    },
  };
}

export function turnRuns(state: SessionState): boolean {
  return state === "working" || state === "needs-you";
}
