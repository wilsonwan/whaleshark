import { useEffect, useMemo, useRef, useState } from "react";
import { failed, useSource } from "../sessions";
import { limitRefreshDelay, reportOffset, type Reading } from "./dashboard";
import { readAhead, reportDelay, reportQueries } from "./read-ahead";
import { readReport } from "./report-requests";
import type { Report } from "./report";
import {
  sameComputer,
  samePrices,
  usageMemory,
  type Choices,
  type Machine,
  type Period,
  type UsageMemory,
} from "./usage-memory";

interface Part {
  machine: Machine;
  pending?: boolean;
  report?: Report;
  keepGrid?: boolean;
  previousRows?: boolean;
  dates?: number[];
  readings?: Reading[];
  truncated?: boolean;
  error?: string;
  unsupported?: boolean;
}

function reading({ id, name }: Machine, entry: Reading["entry"], previous = false): Reading {
  return { machine: id, name, entry, previous };
}

interface ReadCycle {
  period: Period | null;
  refresh: number;
  queryFor: ReturnType<typeof reportQueries>;
}

function watch(
  memory: UsageMemory,
  initial: Part,
  { period, refresh, queryFor }: ReadCycle,
  show: (part: Part) => void,
) {
  const { machine } = initial;
  let current = initial;
  let live = true;
  let timer: ReturnType<typeof setTimeout>;
  let cancel: (() => void) | undefined;
  const valid = () => live && memory.current(machine);
  function publish(part: Part) {
    current = part;
    show(part);
  }
  function read(force = false) {
    if (!valid()) return;
    const prior = current;
    if (!prior.pending) publish({ ...prior, pending: true });
    if (period) {
      const query = queryFor(period);
      const previous = prior.report;
      const reusable =
        previous && reportOffset(previous, prior.dates!, query.buckets) !== undefined;
      let summaryShown = false;
      cancel = readReport(
        machine.source,
        query,
        ({ report, error, unsupported, truncated }, more) => {
          if (more && summaryShown) return;
          let dates = query.buckets;
          let previousRows: boolean | undefined;
          if (report && reusable && samePrices(previous, report)) {
            const rows = previous.rows;
            if (report.scanning && !report.totals.turns && previous.totals.turns) {
              report = { ...previous, scanning: true };
              dates = prior.dates!;
              truncated = prior.truncated;
              previousRows = prior.previousRows;
            } else if (
              rows.length &&
              (more ||
                (report.scanning && (report.next !== null || report.rows.length < rows.length)))
            ) {
              report = { ...report, rows };
              truncated = prior.truncated;
              previousRows = true;
              summaryShown = true;
            }
          }
          const answer = report && { report, dates, truncated, previousRows };
          if (answer && !error) memory.keep(machine, period, answer);
          const keepGrid =
            report?.scanning &&
            !report.totals.turns &&
            !!(previous?.totals.turns || prior.keepGrid);
          publish({ machine, ...answer, pending: more, keepGrid, error, unsupported });
          if (!more) timer = setTimeout(read, report?.scanning ? 1500 : reportDelay);
        },
        valid,
      );
    } else {
      void machine.source
        .usageLimits({ includeScopedCredits: true, ...(force && { refresh: true }) })
        .catch(() => failed<never>("Could not read plan limits."))
        .then((result) => {
          if (!valid()) return;
          const readings = result.ok
            ? result.value.agents.map((entry) => reading(machine, entry))
            : [];
          if (result.ok) {
            memory.keep(machine, null, result.value);
            publish({ machine, readings });
          } else {
            publish({
              machine,
              error: result.failure.message || "Could not read plan limits.",
              unsupported: result.failure.code === "unknown_method",
            });
          }
          timer = setTimeout(read, limitRefreshDelay(readings, Date.now()));
        });
    }
  }
  read(refresh > 0);
  return () => {
    live = false;
    clearTimeout(timer);
    cancel?.();
  };
}

interface View {
  memory: UsageMemory;
  machines: Machine[];
  period: Period | null;
  answers: Choices;
  refresh: number;
}

interface Dashboard {
  view: View;
  requests: Part[];
  parts: Part[];
  previous?: Part[];
}

function start(view: View, last?: Dashboard): Dashboard {
  const { memory, machines, period, refresh, answers } = view;
  const before = last?.view;
  const requests: Part[] = [];
  const parts = machines.map((machine): Part => {
    if (
      last &&
      before?.memory === memory &&
      before.period === period &&
      before.refresh === refresh &&
      before.answers.get(machine.id) === answers.get(machine.id)
    ) {
      const index = last.requests.findIndex(
        ({ machine: m }) => machine.name === m.name && sameComputer(machine, m),
      );
      if (index !== -1) {
        requests.push(last.requests[index]!);
        return last.parts[index]!;
      }
    }
    const answer = memory.read(machine, period);
    const initial: Part = { machine, pending: true };
    if (answer && "agents" in answer)
      initial.readings = answer.agents.map((entry) => reading(machine, entry, true));
    else if (answer) {
      Object.assign(initial, answer);
      if (answer.report.scanning)
        initial.keepGrid = last?.parts.some((p) => p.report === answer.report && p.keepGrid);
    }
    requests.push(initial);
    return initial;
  });
  const previous =
    period &&
    before?.machines === machines &&
    before.answers === answers &&
    before.period?.agent === period.agent &&
    (before.period.days !== period.days || before.period.by !== period.by) &&
    parts.every((part) => !part.report) &&
    last?.parts.some((part) => part.report?.totals.turns)
      ? last.parts
      : undefined;
  return { view, requests, parts, previous };
}

export function useDashboard(
  machines: Machine[],
  period: Period | null,
  refresh: number,
  answers: Choices,
  idle: boolean,
) {
  const memory = usageMemory(useSource());
  const view = useMemo(
    () => ({ memory, machines, period, refresh, answers }),
    [memory, machines, period, refresh, answers],
  );
  const [data, show] = useState(() => start(view));
  if (data.view !== view) show(start(view, data));
  const { requests, parts, previous } = data;
  const cycle = useMemo(() => ({ period, refresh, queryFor: reportQueries() }), [period, refresh]);
  const running = useRef(new Map<Part, () => void>());
  useEffect(() => {
    const readers = running.current;
    return () => {
      for (const stop of readers.values()) stop();
      readers.clear();
    };
  }, []);
  useEffect(() => {
    const readers = running.current;
    for (const [request, stop] of readers) {
      if (requests.includes(request)) continue;
      stop();
      readers.delete(request);
    }
    for (const request of requests) {
      if (readers.has(request)) continue;
      const stop = watch(memory, request, cycle, (part) => {
        show((state) => {
          const index = state.requests.indexOf(request);
          if (index < 0) return state;
          return { ...state, parts: state.parts.with(index, part), previous: undefined };
        });
      });
      readers.set(request, stop);
    }
  }, [memory, requests, cycle]);

  useEffect(() => {
    if (!idle || !period || parts.some((p) => p.pending || p.report?.scanning)) return;
    const ready = parts.filter((p) => p.report && !p.error).map((p) => p.machine);
    if (ready.length) return readAhead(memory, ready, period);
  }, [idle, memory, parts, period]);

  return { parts: previous ?? parts, stale: !!previous };
}
