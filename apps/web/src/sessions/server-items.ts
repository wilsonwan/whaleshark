import type {
  FileChange as ServerFileChange,
  TimelineItem as ServerItem,
  Tool as ServerTool,
} from "@whaleshark/protocol";
import type { FileChange } from "../diff/model";
import type { TimelineItem, Tool } from "../timeline/model";

export function timelineItem(item: ServerItem): TimelineItem {
  const fields = { id: item.id, seq: item.seq, rev: item.rev, time: item.time };
  switch (item.kind) {
    case "user":
      return { ...fields, kind: "user", text: item.text };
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
      };
    case "turn-end":
      return item.outcome === "failed"
        ? { ...fields, kind: "turn-end", outcome: "failed", error: item.error ?? "" }
        : { ...fields, kind: "turn-end", outcome: item.outcome };
    case "request":
    case "unknown":
      return { ...fields, kind: "unknown" };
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
