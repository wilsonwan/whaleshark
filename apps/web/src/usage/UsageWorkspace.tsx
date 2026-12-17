import { ConnectionIcon } from "../machines/ConnectionIcon";
import { useEffect, useMemo, useState } from "react";
import { RotateCw } from "lucide-react";
import { useConnection, useSource, useSourceState, type SessionSource } from "../sessions/data";
import { useMachineName } from "../machines/name";
import { useMinuteClock } from "../sessions/SessionLists";
import { Select } from "../ui/SearchSelect";
import { AccountPlans } from "./AccountPlans";
import { PriceDialog } from "./PriceDialog";
import { machineSettings } from "./PriceOverrides";
import { UsageCharts } from "./UsageCharts";
import {
  accounts,
  agentName,
  limitRefreshDelay,
  providers,
  range,
  type Metric,
  type Reading,
} from "./dashboard";
import { connectionId } from "./usage";
import { append, request, type Page } from "./report-requests";
import type { Query, Report } from "./report";
import "./workspace.css";

interface Machine {
  id: string;
  name: string;
  source: SessionSource;
  connection: number;
}
interface Snapshot {
  reports: Report[];
  readings: Reading[];
  errors: string[];
  pending: boolean;
  dates: number[];
  by: Query["by"];
}
const empty: Snapshot = {
  reports: [],
  readings: [],
  errors: [],
  pending: true,
  dates: [],
  by: "model",
};
function useDashboard(
  machines: Machine[],
  limits: boolean,
  days: number,
  agent: string,
  by: Query["by"],
  refresh: number,
  prices: string,
) {
  const [data, update] = useState(empty);
  useEffect(() => {
    let live = true;
    let cancels: (() => void)[] = [];
    let timer: ReturnType<typeof setTimeout>;
    function read(force: boolean) {
      cancels = [];
      const query: Query = { ...range(days), by, scope: "all", ...(agent && { agent }) };
      const next: Snapshot = {
        ...empty,
        reports: [],
        readings: [],
        errors: [],
        dates: query.buckets!,
        by,
        pending: false,
      };
      let outstanding = machines.length;
      const finish = () => {
        if (!live || --outstanding > 0) return;
        update(next);
        timer = setTimeout(
          () => read(false),
          next.reports.some((r) => r.scanning)
            ? 1500
            : limitRefreshDelay(next.readings, Date.now()),
        );
      };
      if (!outstanding) {
        finish();
        return;
      }
      for (const { source, name, id } of machines) {
        if (limits) {
          void source
            .usageLimits({ includeScopedCredits: true, ...(force && { refresh: true }) })
            .then((result) => {
              if (!live) return;
              if (result.ok)
                for (const entry of result.value.agents)
                  next.readings.push({ entry, name, machine: id });
              else next.errors.push(name + " · " + result.failure.message);
              finish();
            });
        } else {
          function load(page: Page, params: Query) {
            cancels.push(
              request(source, params, (result) => {
                if (!live) return;
                const part = append(page, params, result);
                const report = part.report;
                if (part.error) next.errors.push(name + " · " + part.error);
                else if (report) {
                  if (!report.scanning && report.next !== null && report.rows.length < 2000) {
                    load(part, { ...params, offset: report.next });
                    return;
                  }
                  if (!report.scanning && (report.next !== null || part.truncated))
                    next.errors.push(name + " · Breakdown truncated");
                  next.reports.push(report);
                }
                finish();
              }),
            );
          }
          load({}, query);
        }
      }
    }
    read(refresh > 0);
    return () => {
      live = false;
      clearTimeout(timer);
      for (const cancel of cancels) cancel();
    };
  }, [machines, limits, days, agent, by, refresh, prices]);
  return data;
}
function Panel({
  machines,
  metric,
  days,
  agent,
  refresh,
  prices,
}: {
  machines: Machine[];
  metric: Metric;
  days: number;
  agent: string;
  refresh: number;
  prices: string;
}) {
  const [by, group] = useState<Query["by"]>("model");
  const now = useMinuteClock();
  const [spent, refreshAfterReset] = useState(0);
  const data = useDashboard(
    machines,
    metric === "Limits",
    days,
    agent,
    by,
    refresh + spent,
    metric === "Limits" ? "" : prices,
  );
  const plans = accounts(data.readings.filter((r) => !agent || r.entry.agent === agent));
  const waiting =
    data.pending ||
    data.readings.some((r) => r.entry.state === "waiting" && (!agent || agent === r.entry.agent));
  const scanning = data.reports.some((r) => r.scanning);
  const populated = data.reports.some((r) => r.totals.turns);
  return (
    <>
      {data.errors.map((error, i) => (
        <small role="alert" key={i}>
          {error}
        </small>
      ))}
      {metric === "Limits" ? (
        plans.length ? (
          <AccountPlans
            plans={plans}
            now={now}
            onSpend={async (plan, handle) => {
              const machine = machines.find((m) => m.id === plan.reading.machine);
              const accountKey = plan.limits.account?.key;
              if (!machine || !plan.current || !plan.reading.entry.spendReset || !accountKey)
                throw new Error("Refresh usage to verify this account.");
              const result = await machine.source.spendReset({
                agent: plan.agent,
                accountKey,
                ...(handle && { handle }),
              });
              refreshAfterReset((n) => n + 1);
              if (!result.ok) throw new Error(result.failure.message);
              return result.value.state === "ok"
                ? "Reset used."
                : "Reset used. Refresh usage to check the new balance.";
            }}
          />
        ) : (
          <small role="status">
            {waiting ? "Reading plan limits…" : "No plan limits reported"}
          </small>
        )
      ) : scanning ? (
        <small role="status">Reading history…</small>
      ) : populated ? (
        <UsageCharts
          reports={data.reports}
          dates={data.dates}
          showTokens={metric === "Tokens"}
          by={data.by}
          group={group}
        />
      ) : (
        <small role="status">{waiting ? "Reading usage…" : "No usage in this period"}</small>
      )}
    </>
  );
}
export function UsageWorkspace() {
  const source = useSource(),
    state = useSourceState(),
    connection = useConnection(),
    name = useMachineName();
  const [metric, setMetric] = useState<Metric>("Limits"),
    [days, setDays] = useState(7),
    [machine, choose] = useState(""),
    [agent, filter] = useState(""),
    [refresh, reload] = useState(0);
  const machines = state?.machines ?? [];
  const single = connection.source === "sample" ? "local" : connection.state.machine;
  const targets: Omit<Machine, "source">[] = [];
  function add(id: string, name: string, c: number | undefined) {
    if (c !== undefined && (!machine || machine === id)) targets.push({ id, name, connection: c });
  }
  if (state?.filter === undefined && single) add(single, name ?? single, connectionId(connection));
  else
    for (const row of machines) if (row.active) add(row.id, row.name, connectionId(row.connection));
  const key = JSON.stringify(targets);
  const options = [...providers].map(([value, label]) => ({ value, label }));
  for (const session of state?.sessions ?? [])
    if (!options.some((o) => o.value === session.agent))
      options.push({ value: session.agent, label: session.agentName || agentName(session.agent) });
  const active = useMemo(
    () =>
      (JSON.parse(key) as typeof targets).map((t) => ({
        ...t,
        source: source.forMachine?.(t.id) ?? source,
      })),
    [key, source],
  );
  return (
    <div className="usage-workspace">
      <div className="usage-body">
        <div className="usage-header">
          <div className="flex items-center gap-1">
            {(["Cost", "Tokens", "Limits"] as const).map((item) => (
              <button
                className="usage-action"
                key={item}
                aria-pressed={metric === item}
                onClick={() => setMetric(item)}
              >
                {item}
              </button>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {metric !== "Limits" && (
              <div className="flex">
                {[1, 7, 30, 90].map((d) => (
                  <button
                    key={d}
                    className="usage-action"
                    aria-pressed={days === d}
                    onClick={() => setDays(d)}
                  >
                    {d === 1 ? "24h" : d + "d"}
                  </button>
                ))}
              </div>
            )}
            {state?.filter !== undefined && (
              <Select
                aria-label="Usage connection"
                className="w-auto"
                items={[
                  { value: "", label: "All connections" },
                  ...machines.map((row) => ({
                    value: row.id,
                    label: row.name,
                    icon: <ConnectionIcon machine={row.id} />,
                    disabled: !row.active,
                  })),
                ]}
                value={machine}
                onValueChange={choose}
              />
            )}
            <Select
              aria-label="Usage agent"
              className="w-auto"
              items={[
                { value: "", label: "All agents" },
                ...options.sort((a, b) => a.label.localeCompare(b.label)),
              ]}
              value={agent}
              onValueChange={filter}
            />
            <PriceDialog machines={active} />
            <button
              aria-label="Refresh usage"
              className="usage-action"
              onClick={() => reload((r) => r + 1)}
            >
              <RotateCw size={15} />
            </button>
          </div>
        </div>
        <Panel
          key={key + (metric === "Limits" ? "limits" : "reports")}
          machines={active}
          metric={metric}
          days={days}
          agent={agent}
          refresh={refresh}
          prices={JSON.stringify(
            active.map((row) => machineSettings(state, row.id)?.priceOverrides ?? []),
          )}
        />
      </div>
    </div>
  );
}
