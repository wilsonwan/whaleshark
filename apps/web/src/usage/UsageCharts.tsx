import { useLayoutEffect, useRef, useState } from "react";
import { AgentMark } from "../agent-line/AgentMark";
import { Select } from "../ui/SearchSelect";
import { agentColor, agentShares, agentName, trends } from "./dashboard";
import {
  combine,
  dollars,
  projectLabel,
  tokens,
  type Query,
  type Report,
  type Figures,
} from "./report";

type Line = [string, number[]];
const compact = new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 2 });
function dot(background: string) {
  return <span className="inline-block size-2 rounded-full" style={{ background }} />;
}
function LineMark({ agent }: { agent: string }) {
  return (
    <span className="inline-flex items-center gap-1.5 align-[-3px]">
      {dot(agentColor(agent))}
      <AgentMark agent={agent} />
    </span>
  );
}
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
function points(values: number[]) {
  return Array.from({ length: 535 }, (_, i) => {
    const pos = (i * (values.length - 1)) / 534,
      index = Math.floor(pos),
      v = values[index]!;
    return v + ((values[index + 1] ?? v) - v) * (pos - index);
  });
}
function Graph({
  lines,
  dates,
  showTokens,
}: {
  lines: Line[];
  dates: number[];
  showTokens: boolean;
}) {
  const [cursor, hover] = useState<number>();
  const chart = useRef<SVGSVGElement>(null);
  const previous = useRef(new Map<string, number[]>());
  const high = Math.max(0, ...lines.flatMap(([, v]) => v));
  const unit = 10 ** Math.floor(Math.log10(high || 1));
  const ceiling = high ? (Math.ceil(((high * 1.04) / unit) * 2) * unit) / 2 : 1;
  const last = dates.length - 1;
  const label = (index: number) =>
    new Date(dates[index]!).toLocaleString(
      undefined,
      last === 23 ? { hour: "2-digit", minute: "2-digit" } : { day: "numeric", month: "short" },
    );
  useLayoutEffect(() => {
    const svg = chart.current;
    if (!svg) return;
    const paths = lines.map(([id, values], i) => {
      const end = points(values.map((v) => 198 - (190 * v) / ceiling));
      return {
        id,
        end,
        start: previous.current.get(id),
        area: svg.querySelectorAll("path")[i * 2]!,
        line: svg.querySelectorAll("path")[i * 2 + 1]!,
      };
    });
    const start = performance.now();
    let frame = 0;
    function animate(now: number) {
      const t = Math.max(0, Math.min(1, (now - start) / 440)),
        u = t * t * (3 - 2 * t);
      for (const path of paths) {
        const row = path.end.map((v, i) => v * u + (path.start?.[i] ?? 198) * (1 - u));
        previous.current.set(path.id, row);
        const d = row
          .map((v, i) => (i ? "L" : "M") + ((i * 900) / 534).toFixed(1) + " " + v.toFixed(2))
          .join("");
        path.area.setAttribute("d", d + " L900 198 H0 Z");
        path.line.setAttribute("d", d);
      }
      if (t < 1) frame = requestAnimationFrame(animate);
    }
    animate(window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches ? start + 500 : start);
    return () => cancelAnimationFrame(frame);
  }, [lines, ceiling]);
  return (
    <>
      <div className="usage-legend mt-2 flex flex-wrap gap-x-5 gap-y-1 text-small">
        {lines.map(([id, row]) => (
          <span className="flex items-center gap-2" key={id}>
            <LineMark agent={id} /> <span>{agentName(id)}</span>
            <small>
              {axis(
                row.reduce((a, b) => a + b, 0),
                showTokens,
              )}
            </small>
          </span>
        ))}
      </div>
      <div
        className="usage-graph"
        onPointerLeave={() => hover(undefined)}
        onPointerMove={(event) => {
          const rect = event.currentTarget.getBoundingClientRect();
          hover(
            Math.max(
              0,
              Math.min(last, Math.round((last * (event.clientX - rect.left)) / rect.width)),
            ),
          );
        }}
      >
        {[0, 1, 2, 3, 4].map((i) => (
          <div className="usage-guide" key={i} style={{ top: 4 + i * 23.75 + "%" }}>
            <small>{axis(((4 - i) * ceiling) / 4, showTokens)}</small>
          </div>
        ))}
        <svg
          ref={chart}
          viewBox="0 0 900 200"
          width="100%"
          height="100%"
          preserveAspectRatio="none"
          role="img"
          aria-label={showTokens ? "Tokens by agent" : "Cost by agent"}
        >
          {lines.map(([id]) => (
            <g key={id}>
              <path fill={agentColor(id)} opacity=".055" />
              <path
                fill="none"
                stroke={agentColor(id)}
                strokeWidth="1.8"
                strokeLinejoin="round"
                vectorEffect="non-scaling-stroke"
              />
            </g>
          ))}
        </svg>
        <div className="flex justify-between">
          {[0, 0.25, 0.5, 0.75, 1].map((f) => (
            <small key={f}>{label(Math.round(last * f))}</small>
          ))}
        </div>
        {cursor !== undefined && cursor <= last && (
          <div className="usage-cursor" style={{ left: (cursor / last) * 100 + "%" }}>
            <div style={cursor > last / 2 ? { right: 6 } : { left: 6 }}>
              {label(cursor)}
              {lines.map(([id, v]) => (
                <div key={id}>
                  <LineMark agent={id} /> {agentName(id)} · {axis(v[cursor]!, showTokens)}
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </>
  );
}
const mix = [
  { key: "input", label: "Input", color: "var(--usage-input)" },
  { key: "output", label: "Output", color: "var(--usage-output)" },
  { key: "cacheRead", label: "Cache read", color: "var(--usage-cache-read)" },
  { key: "cacheWrite", label: "Cache write", color: "var(--usage-cache-write)" },
] as const;

function TokenMix({ total }: { total: Figures }) {
  const size = tokens(total);
  const ring = useRef<HTMLDivElement>(null);
  const previous = useRef<number[]>([]);
  const parts = mix.map(({ key }) =>
    size ? Number((BigInt(total[key]) * 10000n) / size) / 100 : 0,
  );
  useLayoutEffect(() => {
    const node = ring.current;
    if (!node) return;
    const from = previous.current;
    let id = 0;
    const start = performance.now();
    function paint(time: number) {
      const t = Math.max(0, Math.min(1, (time - start) / 440)),
        u = t * t * (3 - 2 * t);
      let angle = 0;
      previous.current = parts.map((p, i) => u * p + (1 - u) * (from[i] ?? 0));
      const stops = previous.current.map(
        (p, i) => mix[i]!.color + " " + angle + "% " + (angle += p) + "%",
      );
      node!.style.background =
        "conic-gradient(" + stops.join(",") + ",var(--bg-fill-strong) " + angle + "% 100%)";
      if (t < 1) id = requestAnimationFrame(paint);
    }
    paint(window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches ? start + 500 : start);
    return () => cancelAnimationFrame(id);
  }, [parts]);
  return (
    <article>
      <h3>Token mix</h3>
      <div className="usage-mix">
        <div ref={ring} className="usage-ring">
          <span>{compact.format(size)}</span>
        </div>
        <div className="grow">
          {mix.map(({ key, label, color }, i) => (
            <div key={key} className="usage-entry" title={BigInt(total[key]).toLocaleString()}>
              <span>
                {dot(color)} {label}
              </span>
              {parts[i]!.toFixed(1)}%
            </div>
          ))}
        </div>
      </div>
    </article>
  );
}
function Totals({ total }: { total: Figures }) {
  const savings = total.cacheSavingsMicros;
  const figures = [
    { label: "Output", count: BigInt(total.output) },
    { label: "Uncached input", count: BigInt(total.input) + BigInt(total.cacheWrite) },
    { label: "Cached input", count: BigInt(total.cacheRead) },
    { label: "Total tokens processed", count: tokens(total) },
  ];
  return (
    <article className="usage-totals" aria-label="Totals">
      <div title="What cache reads would have cost at the input price, less what they cost. Counts models with a known price.">
        <small>Cache savings</small>
        <strong>{savings === undefined ? "Not reported" : dollars(BigInt(savings))}</strong>
      </div>
      {figures.map(({ label, count }) => (
        <div key={label} title={count.toLocaleString()}>
          <small>{label}</small>
          <strong>{compact.format(count)}</strong>
        </div>
      ))}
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
  const shares = agentShares(reports);
  const total = combine(reports.map((r) => r.totals));
  const sessions = reports.every((r) => r.sessions !== undefined)
    ? reports.reduce((sum, r) => sum + (r.sessions ?? 0), 0)
    : undefined;
  const lines = trends(reports, dates.length, showTokens).filter(
    ([, v]) => showTokens || v.some((n) => n > 0) || total.priced === "reported",
  );
  const rows = reports.flatMap((r) => r.rows);
  const amount = (f: Figures) =>
    showTokens ? Number(tokens(f)) : Number(f.reportedCostMicros) + Number(f.estimatedCostMicros);
  const max = Math.max(1, ...rows.map(amount));
  return (
    <>
      <article>
        <small>
          {showTokens
            ? "Tokens processed"
            : total.priced === "reported"
              ? "Reported cost"
              : total.priced === "mixed"
                ? "Reported + estimated cost"
                : "Estimated API cost"}
        </small>
        <div className="text-[28px] font-semibold tracking-tight">{value(total, showTokens)}</div>
        {sessions !== undefined && (
          <small>
            {sessions.toLocaleString()} {sessions === 1 ? "session" : "sessions"}
          </small>
        )}
        {lines.length > 0 && <Graph lines={lines} dates={dates} showTokens={showTokens} />}
        {reports.some((r) => !r.trend && r.totals.turns > 0) && (
          <small>Some connections did not report history.</small>
        )}
      </article>
      <Totals total={total} />
      <div className="usage-lower">
        <TokenMix total={total} />
        <article>
          <div className="flex items-center justify-between">
            <h3>Breakdown</h3>
            <Select
              aria-label="Breakdown"
              className="w-auto"
              value={by}
              onValueChange={group}
              items={[
                { value: "model", label: "Model" },
                { value: "project", label: "Project" },
                { value: "session", label: "Session" },
              ]}
            />
          </div>
          <div className="max-h-64 overflow-auto">
            {rows.map((row, i) => {
              const name =
                "model" in row
                  ? (row.model ?? "Default")
                  : "project" in row
                    ? projectLabel(row)
                    : row.title || "Untitled session";
              return (
                <div key={JSON.stringify([name, i])}>
                  <div className="usage-entry">
                    <span className="flex min-w-0 max-w-3/4 items-center gap-2">
                      {"agent" in row && <AgentMark agent={row.agent} />}
                      <span className="truncate" title={name}>
                        {name}
                      </span>
                    </span>
                    {value(row, showTokens)}
                  </div>
                  <div className="usage-track">
                    <span
                      style={{
                        width: (amount(row) / max) * 100 + "%",
                        background:
                          "agent" in row
                            ? agentColor(row.agent)
                            : shares.length === 1
                              ? agentColor(shares[0]!.id)
                              : undefined,
                      }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </article>
      </div>
    </>
  );
}
