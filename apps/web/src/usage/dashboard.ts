import type { AgentLimits, LimitWindow, Limits } from "@whaleshark/protocol";
import { interval, type Report } from "./report";
export const providers = new Map(
  Object.entries({
    codex: "Codex",
    claudecode: "Claude Code",
    opencode: "OpenCode Go",
    grok: "Grok Build",
    antigravity: "Antigravity",
    copilot: "GitHub Copilot",
    pi: "Pi",
  }),
);
/** The usual name of an agent. */
export const agentName = (id: string) => providers.get(id) ?? id;
const hour = 3_600_000;
export function range(days: number, now = Date.now()) {
  const { since, until } = interval(days, now);
  const first = days === 1 ? until - 24 * hour : since;
  return {
    since: first,
    until,
    buckets: Array.from({ length: days === 1 ? 24 : days }, (_, i) => {
      if (days === 1) return first + i * hour;
      const date = new Date(first);
      return date.setDate(date.getDate() + i);
    }),
  };
}
export interface Reading {
  machine: string;
  name: string;
  entry: AgentLimits;
  previous?: boolean;
}
export interface Plan {
  reading: Reading;
  key: string;
  names: string[];
  agent: string;
  limits: Limits;
  at: number;
  current: boolean;
}
function orderedWindows(windows: LimitWindow[]) {
  const groups = new Map<LimitWindow["scope"], LimitWindow[]>();
  for (const window of windows) {
    const group = groups.get(window.scope);
    if (group) group.push(window);
    else groups.set(window.scope, [window]);
  }
  return [...groups.values()].flatMap((group) =>
    group.sort((a, b) => (a.lengthMs ?? Infinity) - (b.lengthMs ?? Infinity)),
  );
}

export function planName(agent: string, plan: string | null) {
  if (!plan || plan === agentName(agent)) return null;
  if (agent === "codex") {
    switch (plan.toLowerCase().replace(/[_ -]/gu, "")) {
      case "prolite":
      case "pro100":
        return "Pro 100";
      case "pro":
      case "pro200":
        return "Pro 200";
      case "promax":
      case "pro500":
        return "Pro 500";
    }
  }
  return plan;
}

export function accounts(readings: Reading[], nameOf: (agent: string) => string = agentName) {
  const plans = new Map<string, Plan>();
  for (const reading of readings) {
    const { machine, name, entry } = reading;
    const { agent, limits } = entry;
    if (!limits || (!limits.windows.length && !limits.banked && !limits.credits?.length)) continue;
    const key = JSON.stringify([
      agent,
      limits.account?.key ?? null,
      limits.account ? null : machine,
    ]);
    const prior = plans.get(key);
    const names = prior?.names ?? [];
    if (!names.includes(name)) names.push(name);
    const at = entry.readAt ?? 0,
      current = !reading.previous && entry.state === "ok";
    const rank = (value: Limits) => (value.credits || value.banked !== null ? 1 : 0);
    if (
      !prior ||
      (current !== prior.current
        ? current
        : (rank(limits) - rank(prior.limits) || at - prior.at) > 0)
    )
      plans.set(key, {
        reading,
        agent,
        key,
        names,
        limits: { ...limits, windows: orderedWindows(limits.windows) },
        at,
        current,
      });
  }
  return [...plans.values()].sort((a, b) => nameOf(a.agent).localeCompare(nameOf(b.agent)));
}
export function windowName(agent: string, w: LimitWindow) {
  const period = w.lengthMs === 18000000 ? "5h" : w.lengthMs === 604800000 ? "Weekly" : w.label;
  if (agent === "claudecode" && period === "Weekly") return "Weekly · " + (w.scope ?? "All models");
  if (agent === "grok") return w.label;
  if (!w.scope || period.includes(w.scope)) return period;
  return w.scope + " · " + period;
}

/** Returns the number of leading buckets to skip, or undefined if that could change the totals or rows. */
export function reportOffset(report: Report, from: number[], dates: number[]) {
  const offset = dates.length === 24 ? (dates[0]! - from[0]!) / hour : from.indexOf(dates[0]!);
  if (offset === 0) return 0;
  if (offset < 0 || offset >= dates.length || !report.trend?.length) return;
  for (const { values } of report.trend) {
    if (values.length !== from.length) return;
    if (
      values
        .slice(0, Math.ceil(offset))
        .some(([tokens, cost]) => Number(tokens) > 0 || Number(cost) > 0)
    )
      return;
  }
  return Math.round(offset);
}

interface DatedReport {
  report?: Report;
  dates?: number[];
}

export function chartData(parts: DatedReport[]) {
  const dates = parts.reduce<number[]>(
    (latest, part) =>
      part.report && part.dates && (!latest.length || part.dates[0]! > latest[0]!)
        ? part.dates
        : latest,
    [],
  );
  const expired = new Set<DatedReport>();
  const reports = parts.flatMap((part): Report | Report[] => {
    const { report, dates: from } = part;
    if (!report || !from) return [];
    const offset = reportOffset(report, from, dates);
    if (offset === undefined) {
      expired.add(part);
      return [];
    }
    if (offset === 0) return report;
    return {
      ...report,
      trend: report.trend?.map(({ agent, values }) => ({
        agent,
        values: values.map((_, i) => values[i + offset] ?? [0, 0]),
      })),
    };
  });
  return { reports, dates, expired };
}

export function trends(reports: Report[], size: number, tokens: boolean) {
  const values = new Map<string, number[]>();
  for (const report of reports)
    for (const { agent, values: points } of report.trend ?? []) {
      if (points.length !== size) continue;
      const row = values.get(agent) ?? Array<number>(size).fill(0);
      points.forEach(([count, cost], i) => {
        row[i] = row[i]! + (tokens ? Number(count) : Number(cost) / 1e6);
      });
      values.set(agent, row);
    }
  return [...values].sort(([a], [b]) => a.localeCompare(b));
}

/** The usual colour of an agent. */
export function agentColor(id: string) {
  return providers.has(id) ? "var(--usage-" + id + ")" : "var(--text-muted)";
}

const dashes = new Map([
  ["claudecode", undefined],
  ["codex", "5 3"],
  ["opencode", "2 5"],
  ["grok", "9 3 3 3"],
  ["antigravity", "10 4"],
  ["copilot", "2 2"],
  ["pi", "7 3 2 3 2 3"],
]);
/** The dash pattern of an agent's line, in pixels, so that a line is known without its colour. */
export const agentDash = (id: string) => dashes.get(id);

/** The agents a report names although they used no tokens and cost nothing. */
export function idleAgents(reports: Pick<Report, "trend">[]) {
  const used = new Map<string, boolean>();
  for (const report of reports)
    for (const { agent, values } of report.trend ?? [])
      used.set(
        agent,
        used.get(agent) || values.some(([count, cost]) => Number(count) > 0 || Number(cost) > 0),
      );
  return new Set([...used].filter(([, any]) => !any).map(([agent]) => agent));
}

export function agentShares(reports: Pick<Report, "trend">[]) {
  const totals = new Map<string, number>();
  for (const report of reports) {
    if (!report.trend) return [];
    for (const { agent, values } of report.trend) {
      const count = values.reduce((sum, [n]) => sum + Number(n), 0);
      if (count > 0) totals.set(agent, (totals.get(agent) ?? 0) + count);
    }
  }
  const size = [...totals.values()].reduce((sum, n) => sum + n, 0);
  return [...totals]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([id, n]) => ({ id, percent: (100 * n) / size }));
}

export function limitRefreshDelay(readings: Reading[], now: number) {
  let delay = 300000;
  for (const { entry } of readings) {
    if (entry.state === "waiting") delay = Math.min(delay, 10000);
    if (entry.state !== "ok" || entry.readAt === null) continue;
    for (const { resetsAt } of entry.limits?.windows ?? []) {
      if (resetsAt !== null && resetsAt > entry.readAt)
        delay = Math.min(delay, Math.max(1000, resetsAt - now + 1000));
    }
  }
  return delay;
}
