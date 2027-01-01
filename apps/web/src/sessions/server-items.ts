import type {
  FileChange as ServerFileChange,
  RequestDetails as ServerRequestDetails,
  TimelineItem as ServerItem,
  Tool as ServerTool,
} from "@whaleshark/protocol";
import type { FileChange } from "../diff";
import { approvalChoices, type QuestionDetails, type RequestDetails } from "../requests/model";
import type { RequestItem, TimelineItem, Tool } from "../timeline/model";

export function timelineItem(item: ServerItem): TimelineItem {
  const fields = { id: item.id, seq: item.seq, rev: item.rev, time: item.time };
  switch (item.kind) {
    case "user":
      return {
        ...fields,
        kind: "user",
        ...(item.quotes && { quotes: item.quotes }),
        ...(item.turn && { turn: item.turn }),
        ...(item.continuesTurn && { continuesTurn: true }),
        text: item.text,
        ...(item.from && { from: item.from }),
        ...(item.forwarded && { forwarded: item.forwarded }),
        ...(item.names && { names: item.names }),
        ...(item.suggestion && { suggestion: item.suggestion }),
        ...(item.automaticId && { automaticId: item.automaticId }),
        ...(item.automatic && { automatic: item.automatic }),
        ...(item.news && { news: item.news }),
        ...(item.attachments && { attachments: item.attachments }),
      };
    case "agent":
      return {
        ...fields,
        kind: "agent",
        author: item.author,
        model: item.model,
        text: item.text,
        streaming: item.streaming,
      };
    case "thinking":
      return { ...fields, kind: "thinking", text: item.text, streaming: item.streaming };
    case "tool":
      return {
        ...fields,
        kind: "tool",
        tool: tool(item.tool),
        status: item.status,
        duration: item.duration,
        ...(item.waited !== undefined && { waited: item.waited }),
      };
    case "turn-end":
      return item.outcome === "failed"
        ? {
            ...fields,
            kind: "turn-end",
            outcome: "failed",
            error: item.error ?? "",
            ...(item.limit && { limit: item.limit }),
            ...(item.signedOut && { signedOut: item.signedOut }),
            ...(item.untrusted && { untrusted: item.untrusted }),
            ...(item.why && { why: item.why }),
          }
        : item.outcome === "stopped" && (item.stoppedBy === "pause" || item.stoppedBy === "restart")
          ? { ...fields, kind: "turn-end", outcome: "stopped", stoppedBy: item.stoppedBy }
          : { ...fields, kind: "turn-end", outcome: item.outcome };
    case "request": {
      const details = requestDetails(item.details);
      if (!details) return { ...fields, kind: "unknown" };
      const { choice, answers, answeredBy, trusted, instead } = item;
      return {
        ...fields,
        kind: "request",
        request: item.request,
        ...(item.background && { background: true }),
        details,
        outcome:
          details.kind === "secret" && item.outcome === "dismissed" ? "declined" : item.outcome,
        ...(choice && { choice }),
        ...(instead && { instead }),
        ...(answers && { answers }),
        ...(answeredBy && { answeredBy }),
        ...(trusted !== undefined && { trusted }),
      } as RequestItem;
    }
    case "compaction": {
      const compaction = {
        ...fields,
        kind: "compaction" as const,
        automatic: item.trigger === "auto",
        tokensBefore: item.tokensBefore,
        tokensAfter: item.tokensAfter,
      };
      return item.status === "failed"
        ? { ...compaction, status: "failed", error: item.error ?? "" }
        : { ...compaction, status: item.status };
    }
    case "page":
      return {
        ...fields,
        kind: "page",
        page: item.page,
        title: item.title,
        size: item.size,
        removed: item.removed,
        version: item.version,
        versions: item.versions,
      };
    case "notice":
      return {
        ...fields,
        kind: "notice",
        text: item.text,
        ...(item.cacheCleanup && { cacheCleanup: item.cacheCleanup }),
        ...(item.browserPage && { browserPage: item.browserPage }),
        ...(item.startsTurn && { startsTurn: true }),
        ...(item.rules && { rules: item.rules }),
      };
    case "build":
    case "proof":
    case "threads":
    case "subagent":
    case "session-move":
    case "agent-switch":
      return item;
    case "unknown":
      return { ...fields, kind: "unknown" };
  }
}

/** A request's details as the UI shows them, or undefined for details the UI cannot show. */
export function requestDetails(server: ServerRequestDetails): RequestDetails | undefined {
  switch (server.kind) {
    case "approval": {
      const { choices } = server;
      if (!choices.some((choice) => choice.allows) || !choices.some((choice) => !choice.allows))
        return undefined;
      const subject =
        server.subject.kind === "edit"
          ? {
              kind: "edit" as const,
              changes: server.subject.changes.map(fileChange),
              changesOmitted: server.subject.changesOmitted,
            }
          : server.subject;
      return {
        kind: "approval",
        title: server.title,
        ...(server.asks && { asks: server.asks }),
        ...(server.more && { more: server.more }),
        reason: server.reason,
        subject,
        ...(server.reads !== undefined && { reads: server.reads }),
        ...(server.edits && { edits: server.edits }),
        ...(server.outside && { outside: server.outside }),
        ...(server.installs && { installs: server.installs }),
        ...(server.message && { message: server.message }),
        ...(server.folderChoice && { folderChoice: server.folderChoice }),
        choices: approvalChoices(choices),
      };
    }
    case "question":
      return {
        kind: "question",
        questions: server.questions as unknown as QuestionDetails["questions"],
      };
    case "trust":
      return server;
    case "secret":
      return {
        kind: "secret",
        what: server.label,
        why: server.reason,
        ...(server.mcp && { mcp: server.mcp }),
        ...(server.mcpSaveFailed && { mcpSaveFailed: server.mcpSaveFailed }),
      };
  }
}

function tool(server: ServerTool): Tool {
  switch (server.kind) {
    case "command":
      return {
        kind: "command",
        command: server.command,
        output: server.output,
        outputTruncated: server.outputTruncated,
        exitCode: server.exitCode,
      };
    case "edit":
      return {
        kind: "edit",
        changes: server.changes.map(fileChange),
        changesOmitted: server.changesOmitted,
      };
    case "read":
      return { kind: "read", path: server.path, lines: server.lines };
    case "search":
      return {
        kind: "search",
        query: server.query,
        path: server.path,
        results: server.results,
        output: server.output,
        outputTruncated: server.outputTruncated,
      };
    case "fetch":
      return {
        kind: "fetch",
        url: server.url,
        output: server.output,
        outputTruncated: server.outputTruncated,
      };
    case "other":
      return {
        kind: "other",
        ...(server.app && { app: server.app }),
        name: server.name,
        summary: server.summary,
        input: server.input,
        output: server.output,
        outputTruncated: server.outputTruncated,
      };
  }
}

function fileChange(server: ServerFileChange): FileChange {
  const where =
    server.change === "renamed"
      ? { change: server.change, path: server.path, oldPath: server.oldPath ?? "" }
      : { change: server.change, path: server.path };
  const content = server.binary
    ? { binary: true as const }
    : { binary: false as const, hunks: server.hunks ?? [] };
  return { ...where, ...content, linesOmitted: server.linesOmitted };
}
