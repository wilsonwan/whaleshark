import { createQueue, type Queue } from "../git";
import type { SessionSource, Outcome } from "../sessions";
import { readable, type Query, type Report } from "./report";

const queues = new WeakMap<SessionSource, Queue>();

export function request(
  source: SessionSource,
  query: Query,
  receive: (result: Outcome<Report>) => void,
) {
  const queue = queues.get(source) ?? createQueue(1);
  queues.set(source, queue);
  const controller = new AbortController();
  const { signal } = controller;
  void queue.run(async () => {
    const result = await source.usageReport(query);
    if (!signal.aborted) receive(result);
  }, signal);
  return () => controller.abort();
}

export interface Page {
  report?: Report;
  error?: string;
  unsupported?: boolean;
  truncated?: boolean;
}

export function append(page: Page, query: Query, result: Outcome<Report>): Page {
  if (!result.ok) {
    const unsupported = result.failure.code === "unknown_method";
    return {
      ...page,
      unsupported,
      error: unsupported
        ? "The server is too old for usage reports"
        : result.failure.message.trim() || "Could not read the usage report.",
    };
  }
  const reply = result.value;
  if (!readable(reply, query.by) || (reply.next !== null && reply.next <= (query.offset ?? 0)))
    return { ...page, error: "The server returned an unreadable usage report." };
  return {
    report: page.report
      ? { ...page.report, rows: [...page.report.rows, ...reply.rows], next: reply.next }
      : reply,
    truncated: query.offset === 100000 && reply.rows.length === 200,
  };
}
