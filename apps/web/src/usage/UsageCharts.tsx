import type { ReactNode } from "react";
import { AgentMark } from "../agent-line/AgentMark";
import { useSourceState } from "../sessions";
import { cx } from "../ui/classes";
import { count } from "../ui/count";
import { Select } from "../ui/SearchSelect";
import { agentShares, agentName, idleAgents, trends } from "./dashboard";
import { Bar } from "./Bar";
import { breakdown } from "./breakdown";
import {
  combine,
  dollars,
  projectLabel,
  tokens,
  type Query,
  type Report,
  type Figures,
} from "./report";
import { LineMark, UsageGraph } from "./UsageGraph";

const compact = new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 2 });
const columns =
  "grid grid-cols-1 gap-x-12 gap-y-8 @3xl:grid-cols-[minmax(0,1.55fr)_minmax(0,1fr)] @3xl:grid-rows-[auto_auto_1fr]";
const mainColumn = "min-w-0 @3xl:row-span-3";
const totalsLook =
  "grid grid-cols-1 gap-x-4 gap-y-5 @2xs:grid-cols-2 @xl:grid-cols-3 @3xl:grid-cols-2";

function value(f: Figures, showTokens: boolean) {
  return showTokens
    ? compact.format(tokens(f))
    : f.priced === "unpriced"
      ? "Unpriced"
      : dollars(BigInt(f.reportedCostMicros) + BigInt(f.estimatedCostMicros));
}
function axis(n: number, showTokens: boolean) {
  return showTokens
    ? compact.format(n)
    : "$" +
        n.toLocaleString(undefined, { maximumFractionDigits: n < 1 ? 4 : 2, notation: "compact" });
}
const counted = (n: number, thing: string) => count(n) + " " + thing + (n === 1 ? "" : "s");
const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);

function Heading({ children }: { children: ReactNode }) {
  return <h2 className="text-ui font-semibold">{children}</h2>;
}

const mix = [
  { key: "input", label: "Input", color: "var(--usage-input)" },
  { key: "output", label: "Output", color: "var(--usage-output)" },
  { key: "cacheRead", label: "Cache read", color: "var(--usage-cache-read)" },
  { key: "cacheWrite", label: "Cache write", color: "var(--usage-cache-write)" },
] as const;
const ringGap = 0.8;

function TokenMix({ total }: { total: Figures }) {
  const size = tokens(total);
  const parts = mix.map(({ key }) =>
    size ? Number((BigInt(total[key]) * 10000n) / size) / 100 : 0,
  );
  return (
    <article className="min-w-0">
      <Heading>Token mix</Heading>
      <div className="mt-4 flex flex-wrap items-center gap-6">
        <div className="relative grid size-28 shrink-0 place-items-center">
          <svg aria-hidden viewBox="0 0 40 40" className="absolute inset-0 size-full -rotate-90">
            {size === 0n && (
              <circle cx="20" cy="20" r="17.5" className="fill-none stroke-line" strokeWidth="5" />
            )}
            {mix.map(({ key, color }, i) => (
              <circle
                key={key}
                cx="20"
                cy="20"
                r="17.5"
                fill="none"
                stroke={color}
                strokeWidth="5"
                pathLength="100"
                className="transition-[stroke-dasharray,stroke-dashoffset] duration-400"
                strokeDasharray={
                  parts[i]! >= 100
                    ? "100 0"
                    : (parts[i] ? Math.max(0.4, parts[i] - ringGap) : 0) + " 100"
                }
                strokeDashoffset={-sum(parts.slice(0, i))}
              />
            ))}
          </svg>
          <span className="font-semibold">{compact.format(size)}</span>
        </div>
        <div className="grid min-w-36 flex-1 gap-2.5">
          {mix.map(({ key, label, color }, i) => (
            <div
              key={key}
              className="flex items-center gap-2.5"
              title={BigInt(total[key]).toLocaleString()}
            >
              <span
                aria-hidden
                className="size-2.5 shrink-0 rounded-mark"
                style={{ background: color }}
              />
              <span className="min-w-0 flex-1 truncate">{label}</span>
              <span className="font-medium">{parts[i]!.toFixed(1)}%</span>
            </div>
          ))}
        </div>
      </div>
    </article>
  );
}

function Figure({ label, title, children }: { label: string; title: string; children: string }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5" title={title}>
      <span className="text-small text-muted">{label}</span>
      <strong className="text-heading">{children}</strong>
    </div>
  );
}
function Totals({ total }: { total: Figures }) {
  const savings = total.cacheSavingsMicros;
  const figures = [
    { label: "Output", size: BigInt(total.output) },
    { label: "Uncached input", size: BigInt(total.input) + BigInt(total.cacheWrite) },
    { label: "Cached input", size: BigInt(total.cacheRead) },
    { label: "Total tokens processed", size: tokens(total) },
  ];
  return (
    <article className={totalsLook} aria-label="Totals">
      <Figure
        label="Cache savings"
        title="What cache reads would have cost at the input price, less what they cost. Counts models with a known price."
      >
        {savings === undefined ? "Not reported" : dollars(BigInt(savings))}
      </Figure>
      {figures.map(({ label, size }) => (
        <Figure key={label} label={label} title={size.toLocaleString()}>
          {compact.format(size)}
        </Figure>
      ))}
    </article>
  );
}

function Breakdown({
  reports,
  showTokens,
  by,
  group,
}: {
  reports: Report[];
  showTokens: boolean;
  by: Query["by"];
  group: (by: Query["by"]) => void;
}) {
  const shares = agentShares(reports);
  const projects = useSourceState()?.projects ?? [];
  const amount = (f: Figures) =>
    showTokens ? Number(tokens(f)) : Number(f.reportedCostMicros) + Number(f.estimatedCostMicros);
  const rows = breakdown(reports, projects).sort((a, b) => amount(b) - amount(a));
  const max = Math.max(1, ...rows.map(amount));
  return (
    <article className="min-w-0">
      <div className="flex items-center justify-between gap-2">
        <Heading>Breakdown</Heading>
        <div className="max-w-48 min-w-0">
          <Select
            aria-label="Breakdown"
            value={by}
            onValueChange={group}
            items={[
              { value: "model", label: "Model" },
              { value: "project", label: "Project" },
              { value: "session", label: "Session" },
            ]}
          />
        </div>
      </div>
      <div className="mt-2 grid max-h-80 grid-cols-1 gap-4 overflow-auto">
        {rows.map((row, i) => {
          const name =
            "model" in row
              ? (row.model ?? "Default")
              : "project" in row
                ? projectLabel(row)
                : row.title || "Untitled session";
          return (
            <div key={JSON.stringify([name, i])}>
              <div className="flex items-center gap-2.5">
                {"agent" in row && <AgentMark agent={row.agent} />}
                <span className="min-w-0 flex-1 truncate" title={name}>
                  {name}
                </span>
                <span className="font-medium">{value(row, showTokens)}</span>
              </div>
              <Bar
                share={amount(row) / max}
                agent={"agent" in row ? row.agent : shares.length === 1 ? shares[0]!.id : undefined}
              />
            </div>
          );
        })}
      </div>
    </article>
  );
}

export function UsageCharts({
  reports,
  dates,
  showTokens,
  by,
  group,
}: {
  reports: Report[];
  dates: number[];
  showTokens: boolean;
  by: Query["by"];
  group: (by: Query["by"]) => void;
}) {
  const total = combine(reports.map((r) => r.totals));
  const sessions = reports.every((r) => r.sessions !== undefined)
    ? reports.reduce((n, r) => n + (r.sessions ?? 0), 0)
    : undefined;
  const idle = idleAgents(reports);
  const lines = trends(reports, dates.length, showTokens).filter(
    ([id, v]) =>
      !idle.has(id) && (showTokens || v.some((n) => n > 0) || total.priced === "reported"),
  );
  const amount = (n: number) => axis(n, showTokens);
  return (
    <div className={columns}>
      <article className={mainColumn}>
        <div className="text-small text-muted">
          {showTokens
            ? "Tokens processed"
            : total.priced === "reported"
              ? "Reported cost"
              : total.priced === "mixed"
                ? "Reported + estimated cost"
                : "Estimated API cost"}
        </div>
        <div className="text-[calc(34px*var(--ui-scale))] leading-tight font-semibold tracking-tight">
          {value(total, showTokens)}
        </div>
        {sessions !== undefined && (
          <div className="text-small text-muted">{counted(sessions, "session")}</div>
        )}
        {lines.length > 0 && (
          <UsageGraph
            name={showTokens ? "Tokens by agent" : "Cost by agent"}
            lines={lines}
            dates={dates}
            amount={amount}
          />
        )}
        <ul className="mt-4 grid grid-cols-1 gap-3">
          {lines
            .map(([id, row]) => ({ id, size: sum(row) }))
            .sort((a, b) => b.size - a.size)
            .map(({ id, size }) => (
              <li key={id} className="flex items-center gap-2.5">
                <LineMark agent={id} />
                <AgentMark agent={id} />
                <span className="min-w-0 flex-1 truncate">{agentName(id)}</span>
                <span className="font-medium">
                  {showTokens ? amount(size) : dollars(BigInt(Math.round(size * 1e6)))}
                </span>
              </li>
            ))}
          {[...idle].map((id) => (
            <li key={id} className="flex items-center gap-2.5">
              <span aria-hidden className="w-6 shrink-0" />
              <AgentMark agent={id} />
              <span className="min-w-0 flex-1 truncate">{agentName(id)}</span>
              <span className="font-medium">{showTokens ? amount(0) : dollars(0n)}</span>
            </li>
          ))}
        </ul>
        {reports.some((r) => !r.trend && r.totals.turns > 0) && (
          <p className="mt-3 text-small text-muted">Some connections did not report history.</p>
        )}
      </article>
      <Totals total={total} />
      <TokenMix total={total} />
      <Breakdown reports={reports} showTokens={showTokens} by={by} group={group} />
    </div>
  );
}

function Blank({ className }: { className: string }) {
  return <div className={cx("rounded-row bg-fill", className)} />;
}

/** Takes the room the charts will take, so that nothing moves when they come. */
export function UsageChartsPending() {
  return (
    <div aria-hidden className={columns}>
      <div className={mainColumn}>
        <Blank className="h-20 w-40" />
        <Blank className="mt-6 mb-9 h-56" />
        <Blank className="mt-4 h-5" />
      </div>
      <div className={totalsLook}>
        {[0, 1, 2, 3, 4].map((i) => (
          <Blank key={i} className="h-13" />
        ))}
      </div>
      <Blank className="h-36" />
      <Blank className="h-32" />
    </div>
  );
}
