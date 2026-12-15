import { useLayoutEffect, useRef, useState } from "react";
import { AgentMark } from "../agent-line/AgentMark";
import { Select } from "../ui/SearchSelect";
import { agentColor, agentShares, agentName, trends } from "./dashboard";
import { combine, counts, dollars, tokens, type Query, type Report, type Figures } from "./report";

type Line = [string, number[]];
const compact = new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 2 });
function dot(background: string) {
  return <span className="inline-block size-2 rounded-full" style={{ background }} />;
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
            {dot(agentColor(id))} <span>{agentName(id)}</span>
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
                  {dot(agentColor(id))} {agentName(id)} · {axis(v[cursor]!, showTokens)}
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </>
  );
}
function TokenMix({ total, shares }: { total: Figures; shares: ReturnType<typeof agentShares> }) {
  const base = shares.length === 1 ? agentColor(shares[0]!.id) : "var(--text-primary)";
  const shades = [68, 43, 85, 100].map(
    (amount) => "color-mix(in srgb," + base + " " + amount + "%,var(--bg-surface))",
  );
  if (shares.length === 1) shades[2] = "color-mix(in srgb," + base + " 52%,var(--text-primary))";
  const outer = useRef<HTMLDivElement>(null);
  const lastShares = useRef(new Map<string, number>());

  const size = tokens(total);
  const ring = useRef<HTMLDivElement>(null);
  const previous = useRef<number[]>([]);
  const parts = counts.map((key) =>
    size ? Number((BigInt(total[key]) * 10000n) / size) / 100 : 0,
  );
  useLayoutEffect(() => {
    const node = ring.current;
    if (!node) return;
    const from = previous.current;
    const initial = lastShares.current;
    let id = 0;
    const start = performance.now();
    function paint(time: number) {
      const t = Math.max(0, Math.min(1, (time - start) / 440)),
        u = t * t * (3 - 2 * t);
      let angle = 0;
      previous.current = parts.map((p, i) => u * p + (1 - u) * (from[i] ?? 0));
      const stops = previous.current.map(
        (p, i) => shades[i] + " " + angle + "% " + (angle += p) + "%",
      );
      node!.style.background =
        "conic-gradient(" + stops.join(",") + ",var(--bg-hover) " + angle + "% 100%)";
      if (outer.current) {
        let offset = 0;
        const next = new Map<string, number>();
        const segments = shares.map(({ id, percent }) => {
          const width = percent * u + (initial.get(id) ?? 0) * (1 - u);
          next.set(id, width);
          return agentColor(id) + " " + offset + "% " + (offset += width) + "%";
        });
        lastShares.current = next;
        outer.current.style.background =
          "conic-gradient(" + segments.join(",") + ",transparent " + offset + "% 100%)";
      } else lastShares.current = new Map();
      if (t < 1) id = requestAnimationFrame(paint);
    }
    paint(window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches ? start + 500 : start);
    return () => cancelAnimationFrame(id);
  }, [parts, shares, shades]);
  return (
    <article>
      <h3>Token mix</h3>
      <div className="usage-mix">
        <div ref={ring} className="usage-ring" data-multiple={shares.length > 1 ? true : undefined}>
          {shares.length > 1 && (
            <div
              className="usage-outer"
              ref={outer}
              role="img"
              aria-label="Token share by agent"
              title={shares
                .map(({ id, percent }) => agentName(id) + " · " + percent.toFixed(1) + "%")
                .join("\n")}
            />
          )}
          <span>{compact.format(size)}</span>
        </div>
        <div className="grow">
          {["Input", "Output", "Cache read", "Cache write"].map((label, i) => (
            <div
              key={label}
              className="usage-entry"
              title={BigInt(total[counts[i]!]).toLocaleString()}
            >
              <span>
                {dot(shades[i]!)} {label}
              </span>
              {parts[i]!.toFixed(1)}%
            </div>
          ))}
        </div>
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
  const shares = agentShares(reports);
  const total = combine(reports.map((r) => r.totals));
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
        {!showTokens && BigInt(total.unpricedTokens) > 0n && (
          <small>{compact.format(BigInt(total.unpricedTokens))} unpriced tokens</small>
        )}
        {lines.length > 0 && <Graph lines={lines} dates={dates} showTokens={showTokens} />}
        {reports.some((r) => !r.trend && r.totals.turns > 0) && (
          <small>Some machines did not report history.</small>
        )}
      </article>
      <div className="usage-lower">
        <TokenMix total={total} shares={shares} />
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
                    ? row.name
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
