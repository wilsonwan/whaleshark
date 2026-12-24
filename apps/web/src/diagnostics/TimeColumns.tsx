import { useState, type KeyboardEvent } from "react";
import { took, turnParts } from "@whaleshark/protocol";
import { cx } from "../ui/classes";
import type { Column } from "./merge";
import { addParts, partColour, partNames, totalOf } from "./parts";
import { columnName, dateName, partsText } from "./words";

const minute = 60_000;
const hour = 60 * minute;
const steps = [1, 2, 5, 10, 15, 30, 60, 120, 180, 360, 720, 1440, 2880, 5760, 14_400].map(
  (minutes) => minutes * minute,
);
const mostLines = 5;
/** The most columns that each have room for a name. */
const mostNamed = 8;

function axisStep(highest: number): number {
  return steps.find((step) => highest / step <= mostLines - 1) ?? Math.ceil(highest / hour) * hour;
}

export function Swatch({ part }: { part: (typeof turnParts)[number] }) {
  return (
    <span
      aria-hidden
      className="size-2.5 shrink-0 rounded-[3px]"
      style={{ background: partColour(part) }}
    />
  );
}

function moved(key: string, from: number, last: number): number | undefined {
  switch (key) {
    case "ArrowLeft":
    case "ArrowDown":
      return Math.max(0, from - 1);
    case "ArrowRight":
    case "ArrowUp":
      return Math.min(last, from + 1);
    case "Home":
      return 0;
    case "End":
      return last;
    default:
      return undefined;
  }
}

function Stack({ parts, highest }: { parts: Column["parts"]; highest: number }) {
  return (
    <span
      className="flex w-3/4 max-w-9 flex-col-reverse gap-0.5 overflow-hidden rounded-t-[4px]"
      style={{ height: `${(100 * totalOf(parts)) / highest}%` }}
    >
      {turnParts.map((part) =>
        parts[part] ? (
          <span
            key={part}
            className="min-h-px basis-0"
            style={{ flexGrow: parts[part], background: partColour(part) }}
          />
        ) : null,
      )}
    </span>
  );
}

function Details({ column, hours, left }: { column: Column; hours: boolean; left: boolean }) {
  const total = totalOf(column.parts);
  return (
    <div
      className={cx(
        "floating-layer absolute top-0 z-10 grid gap-1 rounded-row p-2.5 whitespace-nowrap",
        left ? "right-full mr-2" : "left-full ml-2",
      )}
    >
      <span className="text-muted">{columnName(column.start, hours, true)}</span>
      {total === 0 && <span>No turns</span>}
      {turnParts
        .filter((part) => column.parts[part])
        .map((part) => (
          <span key={part} className="flex items-center gap-2">
            <Swatch part={part} />
            <span className="mr-3">{partNames[part]}</span>
            <span className="ml-auto font-medium">{took(column.parts[part]!)}</span>
          </span>
        ))}
    </div>
  );
}

function Totals({ columns }: { columns: readonly Column[] }) {
  const totals = addParts(columns.map(({ parts }) => parts));
  return (
    <ul className="mt-4 grid gap-x-6 gap-y-2.5 @xl:flex @xl:flex-wrap @xl:justify-between">
      {turnParts.map((part) => (
        <li key={part} className="flex items-center gap-2 @xl:grid @xl:grid-cols-[auto_1fr]">
          <Swatch part={part} />
          <span className="min-w-0 flex-1 text-small text-muted">{partNames[part]}</span>
          <span className="text-ui @xl:col-span-2">{took(totals[part] ?? 0)}</span>
        </li>
      ))}
    </ul>
  );
}

/** Where the time of the turns went, a stacked column for each hour or day. */
export function TimeColumns({ columns, hours }: { columns: readonly Column[]; hours: boolean }) {
  const [cursor, point] = useState<number>();
  const last = columns.length - 1;
  const shown = cursor === undefined ? undefined : Math.min(cursor, last);
  const highest = Math.max(minute, ...columns.map(({ parts }) => totalOf(parts)));
  const step = axisStep(highest);
  const top = Math.ceil(highest / step) * step;
  const lines = Array.from({ length: Math.round(top / step) + 1 }, (_, index) => index * step);
  const every = Math.ceil(columns.length / mostNamed);
  const name = (start: number) =>
    !hours && columns.length > mostNamed ? dateName(start) : columnName(start, hours);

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
    <div className="px-3.5">
      <div className="mt-3 mb-8 ml-13 h-40 text-small text-muted">
        <div
          role="slider"
          tabIndex={0}
          aria-label={hours ? "Time by hour" : "Time by day"}
          aria-valuemin={0}
          aria-valuemax={last}
          aria-valuenow={shown ?? last}
          aria-valuetext={`${columnName(columns[shown ?? last]!.start, hours, true)}: ${partsText(columns[shown ?? last]!.parts)}`}
          className="relative h-full rounded-mark"
          onKeyDown={onKeyDown}
          onFocus={(event) => {
            if (event.currentTarget.matches(":focus-visible")) point(shown ?? last);
          }}
          onBlur={() => point(undefined)}
          onPointerLeave={(event) => {
            if (event.pointerType === "mouse") point(undefined);
          }}
        >
          {lines.map((line) => (
            <span
              key={line}
              aria-hidden
              className="absolute w-full border-t border-line"
              style={{ bottom: `${(100 * line) / top}%` }}
            >
              <span className="absolute right-full -translate-y-1/2 pr-2.5 whitespace-nowrap">
                {line === 0 ? "0" : took(line)}
              </span>
            </span>
          ))}
          <div aria-hidden className="absolute inset-0 flex">
            {columns.map((column, index) => (
              <div
                key={column.start}
                className={cx(
                  "relative flex h-full min-w-0 flex-1 items-end justify-center",
                  index === shown && "bg-hover",
                )}
                onPointerEnter={() => point(index)}
                onPointerDown={() => point(index)}
              >
                <Stack parts={column.parts} highest={top} />
                {(last - index) % every === 0 && (
                  <span className="absolute top-full left-1/2 -translate-x-1/2 pt-1.5 whitespace-nowrap">
                    {name(column.start)}
                  </span>
                )}
                {index === shown && (
                  <Details column={column} hours={hours} left={index > last / 2} />
                )}
              </div>
            ))}
          </div>
        </div>
      </div>
      <table className="sr-only">
        <caption>Where the time went</caption>
        <thead>
          <tr>
            <th scope="col">{hours ? "Hour" : "Day"}</th>
            {turnParts.map((part) => (
              <th key={part} scope="col">
                {partNames[part]}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {columns.map(({ start, parts }) => (
            <tr key={start}>
              <th scope="row">{columnName(start, hours, true)}</th>
              {turnParts.map((part) => (
                <td key={part}>{took(parts[part] ?? 0)}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      <Totals columns={columns} />
    </div>
  );
}
