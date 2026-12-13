import type { SessionSource } from "../sessions/data";
import type { Outcome } from "../sessions/project-actions";
import { readable, type Query, type Report } from "./report";

interface Scan {
  query: Query;
  receive?: (result: Outcome<Report>) => void;
  next?: Scan;
}

const running = new WeakMap<SessionSource, Scan>();

async function run(source: SessionSource, scan: Scan) {
  running.set(source, scan);
  const result = await source.usageReport(scan.query);
  scan.receive?.(result);
  running.delete(source);
  if (scan.next?.receive) void run(source, scan.next);
}

export function request(
  source: SessionSource,
  query: Query,
  receive: NonNullable<Scan["receive"]>,
) {
  const scan: Scan = { query, receive };
  const previous = running.get(source);
  if (previous) previous.next = scan;
  else void run(source, scan);
  return () => {
    delete scan.receive;
  };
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
        ? "This machine's server is too old for usage reports"
        : result.failure.message.trim() || "Could not read the usage report.",
    };
  }
  const reply = result.value;
  if (!readable(reply, query.by) || (reply.next !== null && reply.next <= (query.offset ?? 0)))
    return { ...page, error: "This machine returned an unreadable usage report." };
  return {
    report: page.report
      ? { ...page.report, rows: [...page.report.rows, ...reply.rows], next: reply.next }
      : reply,
    truncated: query.offset === 100000 && reply.rows.length === 200,
  };
}
