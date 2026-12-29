import { ConnectionIcon } from "../machines/ConnectionIcon";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { savedSettings } from "@whaleshark/protocol";
import { RotateCw } from "lucide-react";
import { useSavedSetting } from "../saved-settings";
import {
  useConnection,
  useSource,
  useSourceState,
  type ConnectionStatus,
  type MachineSettings,
  type SessionSource,
  type SourceState,
} from "../sessions";
import { useMachineName } from "../machines/name";
import { useMinuteClock } from "../sessions";
import { cx } from "../ui/classes";
import { IconButton } from "../ui/IconButton";
import { Select } from "../ui/SearchSelect";
import { SegmentedControl } from "../ui/SegmentedControl";
import { AccountPlans, AccountPlansPending } from "./AccountPlans";
import { waitingAgents, type ChoiceComputer } from "./choice";
import { Counted } from "./Counted";
import { PriceDialog } from "./PriceDialog";
import { machineSettings } from "./PriceOverrides";
import { UsageCharts, UsageChartsPending } from "./UsageCharts";
import {
  accounts,
  limitRefreshDelay,
  providers,
  range,
  type Metric,
  type Reading,
} from "./dashboard";
import { useAgentNames } from "./looks";
import { connectionId } from "./usage";
import { UsageQuestion } from "./UsageQuestion";
import { keptSources, useUsageSources } from "./sources";
import { append, request, type Page } from "./report-requests";
import type { Query, Report } from "./report";
import { UpdateHere } from "../connection";
import { listNames } from "../settings";

const metrics = savedSettings["usage.figures"].values.map((value) => ({ value, label: value }));
const periods = [
  { value: "1", label: "24h" },
  { value: "7", label: "7d" },
  { value: "30", label: "30d" },
  { value: "90", label: "90d" },
] as const;
type Days = (typeof periods)[number]["value"];

interface Machine {
  id: string;
  name: string;
  source: SessionSource;
  connection: number;
}
interface Snapshot {
  reports: Report[];
  readings: Reading[];
  errors: { text: string; outdated?: string }[];
  pending: boolean;
  dates: number[];
  by: Query["by"];
  period: string;
}
const empty: Snapshot = {
  reports: [],
  readings: [],
  errors: [],
  pending: true,
  dates: [],
  by: "model",
  period: "",
};
const periodOf = (days: number, agent: string) => JSON.stringify([days, agent]);

function useDashboard(
  machines: Machine[],
  limits: boolean,
  days: number,
  agent: string,
  by: Query["by"],
  refresh: number,
  prices: string,
  /** What may be read, to read again when that changes. */
  answers: string,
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
        period: periodOf(days, agent),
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
              else
                next.errors.push({
                  text: name + " · " + result.failure.message,
                  ...(result.failure.code === "unknown_method" && { outdated: id }),
                });
              finish();
            });
        } else {
          function load(page: Page, params: Query) {
            cancels.push(
              request(source, params, (result) => {
                if (!live) return;
                const part = append(page, params, result);
                const report = part.report;
                if (part.error)
                  next.errors.push({
                    text: name + " · " + part.error,
                    ...(part.unsupported && { outdated: id }),
                  });
                else if (report) {
                  if (!report.scanning && report.next !== null && report.rows.length < 2000) {
                    load(part, { ...params, offset: report.next });
                    return;
                  }
                  if (!report.scanning && (report.next !== null || part.truncated))
                    next.errors.push({ text: name + " · Breakdown truncated" });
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
  }, [machines, limits, days, agent, by, refresh, prices, answers]);
  return data;
}
function Panel({
  machines,
  metric,
  days,
  agent,
  refresh,
  prices,
  answers,
  held,
  asking,
  by,
  group,
}: {
  machines: Machine[];
  metric: Metric;
  days: number;
  agent: string;
  refresh: number;
  prices: string;
  answers: string;
  /** Whether to wait with the numbers. */
  held: boolean;
  /** Whether the question about the agents says why there are none. */
  asking: boolean;
  by: Query["by"];
  group: (by: Query["by"]) => void;
}) {
  const now = useMinuteClock();
  const [spent, refreshAfterReset] = useState(0);
  const read = useDashboard(
    machines,
    metric === "Limits",
    days,
    agent,
    by,
    refresh + spent,
    metric === "Limits" ? "" : prices,
    answers,
  );
  const data = held ? empty : read;
  const readings = data.readings.filter((r) => !agent || r.entry.agent === agent);
  const nameOf = useAgentNames();
  const plans = accounts(readings, nameOf);
  const failures = readings.filter((r) => r.entry.state === "failed");
  const waiting = data.pending || readings.some((r) => r.entry.state === "waiting");
  const scanning = data.reports.some((r) => r.scanning);
  const populated = data.reports.some((r) => r.totals.turns);
  const limits = metric === "Limits";
  const filled = limits ? plans.length > 0 : populated && !scanning;
  const unread =
    (limits && failures.length > 0) ||
    machines.length === 0 ||
    (data.errors.length > 0 && !data.reports.length && !data.readings.length);
  const stale = !limits && !data.pending && data.period !== periodOf(days, agent);
  return (
    <>
      {data.errors.map(({ text, outdated }, i) => (
        <div key={i} className="flex flex-wrap items-center gap-3 text-small">
          <p role="alert" className="text-error">
            {text}
          </p>
          {outdated !== undefined && <UpdateHere machine={outdated} />}
        </div>
      ))}
      {limits &&
        failures.map(({ machine, name, entry }) => (
          <p
            key={JSON.stringify([machine, entry.agent])}
            role="alert"
            className="text-small text-error"
          >
            {name} · {nameOf(entry.agent)} · {entry.message || "Could not read plan limits."}
          </p>
        ))}
      {!filled && (waiting || (!unread && !asking)) && (
        <Status quiet={waiting || scanning}>
          {scanning
            ? "Reading history…"
            : waiting
              ? limits
                ? "Reading plan limits…"
                : "Reading usage…"
              : limits
                ? "No plan limits reported"
                : "No usage in this period"}
        </Status>
      )}
      {!filled &&
        (waiting || scanning) &&
        (limits ? <AccountPlansPending /> : <UsageChartsPending />)}
      {filled && (
        <div
          aria-busy={stale || undefined}
          className={cx("transition-opacity", stale && "opacity-60 delay-300")}
        >
          {limits ? (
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
          ) : (
            <UsageCharts
              reports={data.reports}
              dates={data.dates}
              showTokens={metric === "Tokens"}
              by={data.by}
              group={group}
            />
          )}
        </div>
      )}
    </>
  );
}

function Status({ quiet, children }: { quiet: boolean; children: string }) {
  return (
    <p role="status" className={quiet ? "sr-only" : "py-16 text-center text-muted"}>
      {children}
    </p>
  );
}

function Away({ names }: { names: readonly string[] }) {
  if (names.length === 0) return null;
  return (
    <p className="text-small text-muted wrap-anywhere">
      {`Without ${listNames(names)}, which ${names.length === 1 ? "is" : "are"} not connected.`}
    </p>
  );
}

/** The computers to ask, as text that is the same while they are, all ids, and the names of those away. */
function split(
  shown: readonly { id: string; name: string; connection: ConnectionStatus }[],
  chosen: string,
): { key: string; ids: string[]; away: string[] } {
  const targets: Omit<Machine, "source">[] = [];
  const ids: string[] = [];
  const away: string[] = [];
  for (const { id, name, connection: status } of shown) {
    if (chosen && chosen !== id) continue;
    ids.push(id);
    const connection = connectionId(status);
    if (connection === undefined) away.push(name);
    else targets.push({ id, name, connection });
  }
  return { key: JSON.stringify(targets), ids, away };
}

/** Longer than this the page does not wait to know whether there is something to ask. */
const patienceMs = 500;

/** Asks one computer what could be read, for as long as the page shows it. */
function AskSources({
  machine,
  settings,
  refresh,
  onAnswer,
}: {
  machine: Machine;
  settings: MachineSettings;
  refresh: number;
  onAnswer: () => void;
}) {
  const answer = useUsageSources(machine.source, machine.connection, settings, refresh);
  useEffect(onAnswer, [answer, onAnswer]);
  return null;
}

/**
  The computers on the page that ask before they read, with what they could read. An answer given
  here counts from the moment that the computer took it.
*/
function useChoices(active: readonly Machine[], state: SourceState | undefined) {
  const [, answered] = useState(0);
  const [given, setGiven] = useState<ReadonlyMap<string, Record<string, boolean>>>(new Map());
  const asked = active.flatMap((machine) => {
    const settings = machineSettings(state, machine.id);
    return settings?.usageSources ? [{ machine, settings }] : [];
  });
  const computers: ChoiceComputer[] = asked.map(({ machine, settings }) => ({
    id: machine.id,
    name: machine.name,
    source: machine.source,
    sources: keptSources(machine.source, machine.connection)?.sources ?? [],
    answers: { ...given.get(machine.id), ...settings.usageSources },
  }));
  const key = JSON.stringify(active.map(({ id, connection }) => [id, connection]));
  const [impatient, setImpatient] = useState("");
  const isWaiting = asked.some(({ machine }) => !keptSources(machine.source, machine.connection));
  useEffect(() => {
    if (!isWaiting) return;
    const timer = setTimeout(() => setImpatient(key), patienceMs);
    return () => clearTimeout(timer);
  }, [isWaiting, key]);
  return {
    asked,
    /** The answers as text, which is the same while they are. */
    answers: JSON.stringify(
      computers.map(({ answers }) =>
        Object.keys(answers)
          .sort()
          .map((agent) => [agent, answers[agent]]),
      ),
    ),
    asking: waitingAgents(computers).length > 0,
    computers,
    held: isWaiting && impatient !== key,
    onAnswer: useCallback(() => answered((n) => n + 1), []),
    give: (machine: string, answers: Readonly<Record<string, boolean>>) =>
      setGiven((before) => new Map(before).set(machine, { ...before.get(machine), ...answers })),
  };
}

export function UsageWorkspace() {
  const source = useSource(),
    state = useSourceState(),
    connection = useConnection(),
    name = useMachineName();
  const [metric, setMetric] = useSavedSetting("usage.figures");
  const [days, setDays] = useState<Days>("7"),
    [machine, choose] = useState(""),
    [agent, chooseAgent] = useState(""),
    [by, group] = useState<Query["by"]>("model"),
    [refresh, reload] = useState(0);
  const machines = state?.machines ?? [];
  const single = connection.source === "sample" ? "local" : connection.state.machine;
  const shown =
    state?.filter === undefined && single
      ? [{ id: single, name: name ?? single, connection }]
      : machines.filter((row) => row.active);
  const { key, ids, away } = split(shown, machine);
  const nameOf = useAgentNames();
  const options = [...providers.keys()].map((value) => ({ value, label: nameOf(value) }));
  for (const session of state?.sessions ?? [])
    if (!options.some((o) => o.value === session.agent))
      options.push({ value: session.agent, label: session.agentName || nameOf(session.agent) });
  const agentLabel = options.find(({ value }) => value === agent)?.label ?? agent;
  const active = useMemo(
    () =>
      (JSON.parse(key) as Omit<Machine, "source">[]).map((t) => ({
        ...t,
        source: source.forMachine?.(t.id) ?? source,
      })),
    [key, source],
  );
  const { asked, asking, computers, answers, held, onAnswer, give } = useChoices(active, state);
  const figures = useRef<HTMLDivElement>(null);
  return (
    <div className="@container min-h-0 flex-1 overflow-auto">
      <div className="mx-auto flex w-full max-w-372 flex-col gap-6 px-4 pt-3 pb-12 @xl:px-8">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div ref={figures} className="contents">
            <SegmentedControl
              aria-label="Usage figures"
              options={metrics}
              value={metric}
              onValueChange={setMetric}
            />
          </div>
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            {metric !== "Limits" && (
              <SegmentedControl
                aria-label="Usage period"
                options={periods}
                value={days}
                onValueChange={setDays}
              />
            )}
            {state?.filter !== undefined && (
              <div className="max-w-48 min-w-0">
                <Select
                  aria-label="Usage connection"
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
              </div>
            )}
            <div className="max-w-48 min-w-0">
              <Select
                aria-label="Usage agent"
                items={[
                  { value: "", label: "All agents" },
                  ...options.sort((a, b) => a.label.localeCompare(b.label)),
                ]}
                value={agent}
                onValueChange={chooseAgent}
              />
            </div>
            <PriceDialog machines={active} />
            <IconButton
              label="Refresh usage"
              icon={<RotateCw />}
              onClick={() => reload((r) => r + 1)}
            />
          </div>
        </div>
        <Away names={away} />
        {asked.map(({ machine, settings }) => (
          <AskSources
            key={machine.id}
            machine={machine}
            settings={settings}
            refresh={refresh}
            onAnswer={onAnswer}
          />
        ))}
        <UsageQuestion
          computers={computers}
          shown={ids}
          onAnswer={give}
          onLeave={() =>
            figures.current
              ?.querySelector<HTMLElement>("[data-pressed]")
              ?.focus({ preventScroll: true })
          }
        />
        <Panel
          key={key + (metric === "Limits" ? "limits" : "reports")}
          machines={active}
          metric={metric}
          days={Number(days)}
          agent={agent}
          refresh={refresh}
          by={by}
          group={group}
          prices={JSON.stringify(
            active.map((row) => machineSettings(state, row.id)?.priceOverrides ?? []),
          )}
          answers={answers}
          held={held}
          asking={asking}
        />
        {!asking && !held && (
          <Counted
            computers={computers}
            filter={agent ? { agent, name: agentLabel } : undefined}
            several={shown.length > 1}
          />
        )}
      </div>
    </div>
  );
}
