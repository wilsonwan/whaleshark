import { useCustomReadings } from "./custom";
import { lazy, memo, Suspense, useMemo, useState } from "react";
import { UpdateHere } from "../connection";
import { useSource } from "../sessions";
import { listNames } from "../settings";
import { useSavedSetting } from "../saved-settings";
import { accounts, chartData } from "./dashboard";
import { plansLook, useAgentNames } from "./looks";
import type { Query } from "./report";
import { UsageCharts, UsageChartsPending } from "./UsageCharts";
import { useDashboard } from "./use-dashboard";
import { usageMemory, type Choices, type Machine } from "./usage-memory";

const AccountPlans = lazy(() => import("./AccountPlans"));

/** Takes the room the first accounts will take, so that nothing moves when they come. */
function AccountPlansPending() {
  return (
    <div aria-hidden className={plansLook}>
      {[0, 1, 2].map((i) => (
        <div key={i} className="h-52 rounded-card bg-fill" />
      ))}
    </div>
  );
}

interface Props {
  machines: Machine[];
  selected: number;
  days: number;
  agent: string;
  refresh: number;
  answers: Choices;
  held: boolean;
  asking: boolean;
  idle: boolean;
  by: Query["by"];
  group: (by: Query["by"]) => void;
}

export const UsagePanel = memo(function UsagePanel({
  machines,
  selected,
  days,
  agent,
  refresh,
  answers,
  held,
  asking,
  idle,
  by,
  group,
}: Props) {
  const memory = usageMemory(useSource());
  const [metric] = useSavedSetting("usage.figures");
  const [spent, refreshAfterReset] = useState(0);
  const limits = metric === "Limits";
  const period = useMemo(() => (limits ? null : { days, agent, by }), [limits, days, agent, by]);
  const { parts, stale } = useDashboard(machines, period, refresh + spent, answers, idle);
  const nameOf = useAgentNames();
  const { reports, dates, expired } = useMemo(() => chartData(parts), [parts]);
  const readings = parts
    .flatMap((part) => part.readings ?? [])
    .filter((r) => !agent || r.entry.agent === agent);
  const plans = accounts(readings, nameOf);
  const custom = useCustomReadings(machines, limits && !agent, refresh);
  const failures = readings.filter((r) => r.entry.state === "failed");
  const waitingPlans = readings.filter((r) => r.entry.state === "waiting");
  const errors = parts.filter((part) => part.error || part.truncated);
  const waitingFor = parts.filter(
    (part) =>
      stale ||
      part.pending ||
      custom.pending.has(part.machine.id) ||
      part.report?.scanning ||
      expired.has(part) ||
      waitingPlans.some((r) => r.machine === part.machine.id),
  );
  const waiting = held || waitingFor.length > 0;
  const filled =
    custom.entries.length > 0 ||
    (!held &&
      (limits ? plans.length > 0 : parts.some((p) => p.report?.totals.turns || p.keepGrid)));
  const missing = !machines.length || selected > machines.length;
  const unread = missing || failures.length > 0 || errors.length > 0;
  const empty =
    !filled &&
    custom.pending.size === 0 &&
    !held &&
    !unread &&
    !asking &&
    (limits
      ? !waitingPlans.length && parts.every((p) => p.readings !== undefined)
      : parts.every(({ report }) => report?.next === null && !report.scanning));
  const scanning = waitingFor.filter((part) => !stale && part.report?.scanning);
  const loading = waitingFor.filter((part) => !scanning.includes(part));
  const where = (list: typeof parts) =>
    selected > 1 && !held ? " on " + listNames(list.map((p) => p.machine.name)) : "";
  const previousRows = !stale && filled && parts.some((p) => p.previousRows && !expired.has(p));
  const activity =
    !held && scanning.length
      ? "Reading history" + where(scanning) + (loading.length ? " and usage" + where(loading) : "")
      : (limits ? "Reading plan limits" : "Reading usage") + where(loading);
  return (
    <div>
      <div className="-mt-6 flex min-h-6 flex-col justify-center text-small text-muted">
        {waiting && (
          <p role="status" className="wrap-anywhere">
            {stale ? "Showing the previous figures. " : filled && !limits ? "Figures so far. " : ""}
            {previousRows && "Showing the previous breakdown. "}
            {activity}…
          </p>
        )}
      </div>
      {!held &&
        errors.map(({ machine, error, unsupported }) => (
          <div key={machine.id} className="mb-3 flex flex-wrap items-center gap-3 text-small">
            <p role="alert" className="text-error">
              {machine.name} · {error || "Breakdown truncated"}
            </p>
            {unsupported && <UpdateHere machine={machine.id} />}
          </div>
        ))}
      {!held &&
        failures.map(({ machine, name, entry }) => (
          <p
            key={JSON.stringify([machine, entry.agent])}
            role="alert"
            className="mb-3 text-small text-error"
          >
            {name} · {nameOf(entry.agent)} · {entry.message || "Could not read plan limits."}
          </p>
        ))}
      {empty && (
        <p role={waiting ? undefined : "status"} className="py-16 text-center text-muted">
          {limits ? "No plan limits reported" : "No usage in this period"}
        </p>
      )}
      {!filled && !empty && waiting && (limits ? <AccountPlansPending /> : <UsageChartsPending />)}
      {filled && (
        <div aria-busy={waiting || undefined}>
          {limits ? (
            <Suspense fallback={<AccountPlansPending />}>
              <AccountPlans
                plans={held ? [] : plans}
                custom={custom.entries}
                onSpend={async (plan, handle) => {
                  const machine = machines.find((m) => m.id === plan.reading.machine);
                  const accountKey = plan.limits.account?.key;
                  if (
                    !machine ||
                    !memory.current(machine) ||
                    !plan.current ||
                    !plan.reading.entry.spendReset ||
                    !accountKey
                  )
                    throw new Error("Refresh usage to verify this account.");
                  const result = await machine.source.spendReset({
                    agent: plan.agent,
                    accountKey,
                    ...(plan.reading.entry.resetId && { resetId: plan.reading.entry.resetId }),
                    ...(handle && { handle }),
                  });
                  refreshAfterReset((n) => n + 1);
                  if (!result.ok) throw new Error(result.failure.message);
                  return result.value.state === "ok"
                    ? "Reset used."
                    : "Reset used. Refresh usage to check the new balance.";
                }}
              />
            </Suspense>
          ) : (
            <UsageCharts
              reports={reports}
              dates={dates}
              showTokens={metric === "Tokens"}
              by={by}
              group={group}
              breakdownKey={JSON.stringify([days, agent])}
              waiting={waiting}
              partial={waiting || missing || errors.some((part) => part.error)}
            />
          )}
        </div>
      )}
    </div>
  );
});
