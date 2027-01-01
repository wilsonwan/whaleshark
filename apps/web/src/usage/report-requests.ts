import { createQueue, type Queue } from "../git";
import { usagePricingFeature } from "@whaleshark/protocol";
import { failed, hasFeature, type SessionSource, type Outcome } from "../sessions";
import { knownSpeeds, readable, type Query, type Report } from "./report";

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
    const cancelled = new Promise<void>((resolve) =>
      signal.addEventListener("abort", () => resolve(), { once: true }),
    );
    const result = await Promise.race([
      source.usageReport(query).catch(() => failed<Report>("Could not read the usage report.")),
      cancelled,
    ]);
    if (!signal.aborted && result) {
      if (result.ok && hasFeature(source.getConnection(), usagePricingFeature))
        knownSpeeds(result.value);
      receive(result);
    }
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
      ? {
          ...page.report,
          rows: [...page.report.rows, ...reply.rows],
          next: reply.next,
          scanning: reply.scanning,
        }
      : reply,
    truncated: query.offset === 100000 && reply.rows.length === 200,
  };
}

export function readReport(
  source: SessionSource,
  query: Query,
  receive: (page: Page, more: boolean) => void,
  current: () => boolean,
) {
  let cancel: () => void;
  function load(page: Page, params: Query) {
    cancel = request(source, params, (result) => {
      if (!current()) return;
      const part = append(page, params, result);
      const { report } = part;
      if (!part.error && report && !report.scanning && report.next !== null) {
        if (report.rows.length < 2000) {
          receive(part, true);
          load(part, { ...params, offset: report.next });
          return;
        }
        part.truncated = true;
      }
      receive(part, false);
    });
  }
  load({}, query);
  return () => cancel();
}
