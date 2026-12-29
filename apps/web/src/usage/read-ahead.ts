import { range } from "./dashboard";
import { readReport } from "./report-requests";
import type { Machine, Period, UsageMemory } from "./usage-memory";

export const periods = [
  { value: "1", label: "24h" },
  { value: "7", label: "7d" },
  { value: "30", label: "30d" },
  { value: "90", label: "90d" },
] as const;

export const reportDelay = 300_000;

/** All computers in one refresh use the same rolling 24-hour window. */
export function reportQueries() {
  let rolling: number | undefined;
  return ({ days, agent, by }: Period) => {
    const now = Date.now();
    if (rolling === undefined || now < rolling || now - rolling >= reportDelay) rolling = now;
    return {
      ...range(days, days === 1 ? rolling : now),
      by,
      scope: "all" as const,
      ...(agent && { agent }),
    };
  };
}

interface Network extends EventTarget {
  saveData?: boolean;
  metered?: boolean;
  type?: string;
  effectiveType?: string;
  downlink?: number;
  rtt?: number;
}

function available(network?: Network) {
  return (
    !document.hidden &&
    navigator.onLine !== false &&
    !network?.saveData &&
    !network?.metered &&
    network?.type !== "cellular" &&
    network?.type !== "none" &&
    !["slow-2g", "2g", "3g"].includes(network?.effectiveType ?? "") &&
    (network?.downlink === undefined || network.downlink > 1.5) &&
    (network?.rtt === undefined || network.rtt < 500)
  );
}

export function readAhead(memory: UsageMemory, machines: Machine[], shown: Period) {
  const network = (navigator as Navigator & { connection?: Network }).connection;
  const queryFor = reportQueries();
  const remaining = periods
    .map(({ value }) => Number(value))
    .filter((days) => days !== shown.days)
    .flatMap((days) => machines.map((machine) => ({ machine, period: { ...shown, days } })));
  let stopped = false;
  let cancel: (() => void) | undefined;
  let idle: number | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function rest() {
    clearTimeout(timer);
    if (idle !== undefined) window.cancelIdleCallback?.(idle);
    idle = undefined;
    if (stopped || cancel || !remaining.length || !available(network)) return;
    timer = setTimeout(() => {
      if (typeof window.requestIdleCallback === "function") idle = window.requestIdleCallback(next);
      else next();
    }, 600);
  }

  function next() {
    idle = undefined;
    if (stopped || cancel || !available(network)) return;
    const job = remaining[0];
    if (!job) return;
    const { machine, period } = job;
    if (!memory.current(machine) || memory.has(machine, period)) {
      remaining.shift();
      rest();
      return;
    }
    const query = queryFor(period);
    cancel = readReport(
      machine.source,
      query,
      ({ report, error, truncated }, more) => {
        if (more) return;
        cancel = undefined;
        remaining.shift();
        if (report && !error)
          memory.keep(machine, period, { report, dates: query.buckets, truncated }, true);
        rest();
      },
      () => !stopped && available(network) && memory.current(machine),
    );
  }

  function changed() {
    if (!available(network)) {
      cancel?.();
      cancel = undefined;
    }
    rest();
  }
  document.addEventListener("visibilitychange", changed);
  document.addEventListener("keydown", rest);
  document.addEventListener("pointerdown", rest);
  document.addEventListener("scroll", rest, true);
  window.addEventListener("online", changed);
  window.addEventListener("offline", changed);
  network?.addEventListener?.("change", changed);
  rest();
  return () => {
    stopped = true;
    cancel?.();
    rest();
    document.removeEventListener("visibilitychange", changed);
    document.removeEventListener("keydown", rest);
    document.removeEventListener("pointerdown", rest);
    document.removeEventListener("scroll", rest, true);
    window.removeEventListener("online", changed);
    window.removeEventListener("offline", changed);
    network?.removeEventListener?.("change", changed);
  };
}
