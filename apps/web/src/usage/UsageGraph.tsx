import { useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { cx } from "../ui/classes";
import { agentDash } from "./dashboard";
import { useAgentNames, useLineColours } from "./looks";

export type Line = [agent: string, values: number[]];

const height = 200;
const floor = 198;
const steps = 534;

function points(values: number[]) {
  return Array.from({ length: steps + 1 }, (_, i) => {
    const pos = (i * (values.length - 1)) / steps,
      index = Math.floor(pos),
      v = values[index]!;
    return v + ((values[index + 1] ?? v) - v) * (pos - index);
  });
}

export function LineMark({ agent }: { agent: string }) {
  const colourOf = useLineColours();
  return (
    <svg aria-hidden viewBox="0 0 24 4" className="h-1 w-6 shrink-0">
      <line
        x2="24"
        y1="2"
        y2="2"
        stroke={colourOf(agent)}
        strokeWidth="2"
        strokeDasharray={agentDash(agent)}
      />
    </svg>
  );
}

function moved(key: string, from: number, last: number) {
  switch (key) {
    case "ArrowLeft":
    case "ArrowDown":
      return Math.max(0, from - 1);
    case "ArrowRight":
    case "ArrowUp":
      return Math.min(last, from + 1);
    case "PageDown":
      return Math.max(0, from - 7);
    case "PageUp":
      return Math.min(last, from + 7);
    case "Home":
      return 0;
    case "End":
      return last;
    default:
      return undefined;
  }
}

export function UsageGraph({
  name,
  lines,
  dates,
  amount,
}: {
  name: string;
  lines: Line[];
  dates: number[];
  amount: (value: number) => string;
}) {
  const nameOf = useAgentNames();
  const colourOf = useLineColours();
  const [cursor, point] = useState<number>();
  const chart = useRef<SVGSVGElement>(null);
  const previous = useRef(new Map<string, number[]>());
  const high = Math.max(0, ...lines.flatMap(([, v]) => v));
  const unit = 10 ** Math.floor(Math.log10(high || 1));
  const ceiling = high ? (Math.ceil(((high * 1.04) / unit) * 2) * unit) / 2 : 1;
  const last = dates.length - 1;
  const shown = cursor === undefined ? undefined : Math.min(cursor, last);
  const y = (value: number) => floor - (190 * value) / ceiling;
  const label = (index: number) =>
    new Date(dates[index]!).toLocaleString(
      undefined,
      last === 23 ? { hour: "2-digit", minute: "2-digit" } : { day: "numeric", month: "short" },
    );
  useLayoutEffect(() => {
    const svg = chart.current;
    if (!svg) return;
    const paths = lines.map(([id, values], i) => {
      const end = points(values.map((v) => floor - (190 * v) / ceiling));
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
        const row = path.end.map((v, i) => v * u + (path.start?.[i] ?? floor) * (1 - u));
        previous.current.set(path.id, row);
        const d = row
          .map((v, i) => (i ? "L" : "M") + ((i * 900) / steps).toFixed(1) + " " + v.toFixed(2))
          .join("");
        path.area.setAttribute("d", d + ` L900 ${floor} H0 Z`);
        path.line.setAttribute("d", d);
      }
      if (t < 1) frame = requestAnimationFrame(animate);
    }
    animate(window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches ? start + 500 : start);
    return () => cancelAnimationFrame(frame);
  }, [lines, ceiling]);

  function onKeyDown(event: KeyboardEvent) {
    if (event.key === "Escape" && cursor !== undefined) {
      event.stopPropagation();
      point(undefined);
      return;
    }
    const next = moved(event.key, shown ?? last, last);
    if (next === undefined) return;
    event.preventDefault();
    point(next);
  }

  return (
    <div className="mt-6 mr-1 mb-9 ml-12 h-56 text-small text-muted">
      <div
        role="slider"
        tabIndex={0}
        aria-label={name}
        aria-valuemin={0}
        aria-valuemax={last}
        aria-valuenow={shown ?? last}
        aria-valuetext={
          label(shown ?? last) +
          ": " +
          lines.map(([id, v]) => nameOf(id) + " " + amount(v[shown ?? last]!)).join(", ")
        }
        className="relative h-full cursor-crosshair rounded-mark"
        onKeyDown={onKeyDown}
        onFocus={(event) => {
          if (event.currentTarget.matches(":focus-visible")) point(shown ?? last);
        }}
        onBlur={() => point(undefined)}
        onPointerLeave={() => point(undefined)}
        onPointerMove={(event) => {
          const rect = event.currentTarget.getBoundingClientRect();
          const index = Math.round((last * (event.clientX - rect.left)) / rect.width);
          point(Math.max(0, Math.min(last, index)));
        }}
      >
        {[0, 1, 2, 3, 4].map((i) => (
          <div
            key={i}
            aria-hidden
            className="pointer-events-none absolute w-full border-t border-line"
            style={{ top: 4 + i * 23.75 + "%" }}
          >
            <span className="absolute right-full -translate-y-1/2 pr-2 whitespace-nowrap">
              {amount(((4 - i) * ceiling) / 4)}
            </span>
          </div>
        ))}
        <svg
          ref={chart}
          viewBox={`0 0 900 ${height}`}
          preserveAspectRatio="none"
          role="img"
          aria-label={name}
          className="relative block size-full overflow-visible"
        >
          {lines.map(([id]) => (
            <g key={id}>
              <path fill={colourOf(id)} opacity=".08" />
              <path
                fill="none"
                stroke={colourOf(id)}
                strokeWidth="2"
                strokeLinejoin="round"
                strokeDasharray={agentDash(id)}
                vectorEffect="non-scaling-stroke"
              />
            </g>
          ))}
        </svg>
        {[0, 0.25, 0.5, 0.75, 1].map((share, i) => {
          const index = Math.round(last * share);
          return (
            <span
              key={share}
              aria-hidden
              className={cx(
                "absolute top-full pt-1.5 whitespace-nowrap",
                i === 0 ? "" : i === 4 ? "-translate-x-full" : "-translate-x-1/2",
                i % 2 ? "hidden @xl:block" : i === 2 ? "hidden @2xs:block" : "",
              )}
              style={{ left: (100 * index) / last + "%" }}
            >
              {label(index)}
            </span>
          );
        })}
        {shown !== undefined && (
          <div
            aria-hidden
            className="pointer-events-none absolute inset-y-0 z-10 border-l border-muted"
            style={{ left: (shown / last) * 100 + "%" }}
          >
            {lines.map(([id, v]) => (
              <span
                key={id}
                className="absolute size-2.5 -translate-1/2 rounded-full border-2 border-sheet"
                style={{ top: (100 * y(v[shown]!)) / height + "%", background: colourOf(id) }}
              />
            ))}
            <div
              className={cx(
                "floating-layer absolute top-0 grid gap-1 rounded-row p-2.5 whitespace-nowrap text-primary",
                shown > last / 2 ? "right-2" : "left-2",
              )}
            >
              <span className="text-muted">{label(shown)}</span>
              {lines.map(([id, v]) => (
                <span key={id} className="flex items-center gap-2">
                  <LineMark agent={id} />
                  <span className="mr-2">{nameOf(id)}</span>
                  <span className="ml-auto font-medium">{amount(v[shown]!)}</span>
                </span>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
