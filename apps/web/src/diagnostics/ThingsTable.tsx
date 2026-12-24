import { took } from "@whaleshark/protocol";
import { Tooltip } from "../ui/Tooltip";
import type { Column, MergedThing } from "./merge";
import { columnName } from "./words";

const width = 84;
const height = 24;
const inset = 4;

const roomOverUsual = 1.6;

function Line({
  line,
  usual,
  columns,
  hours,
  warns,
}: {
  line: MergedThing["line"];
  usual: number;
  columns: readonly Column[];
  hours: boolean;
  warns: boolean;
}) {
  const highest = Math.max(1, roomOverUsual * usual, ...line.map((ms) => ms ?? 0));
  const points = line.flatMap((ms, index) =>
    ms === null
      ? []
      : [
          {
            name: columnName(columns[index]!.start, hours, true),
            ms,
            x: inset + ((width - 2 * inset) * index) / Math.max(1, line.length - 1),
            y: height - inset - ((height - 2 * inset) * ms) / highest,
          },
        ],
  );
  const last = points.at(-1);
  return (
    <svg
      role="img"
      aria-label={points.map(({ name, ms }) => `${name}: ${took(ms)}`).join(", ") || "No times"}
      viewBox={`0 0 ${width} ${height}`}
      className="ml-auto h-6 w-21"
    >
      <polyline
        points={points.map(({ x, y }) => `${x},${y}`).join(" ")}
        className="fill-none stroke-muted"
        strokeWidth="1.5"
        strokeLinejoin="round"
        strokeLinecap="round"
      />
      {last && (
        <circle
          cx={last.x}
          cy={last.y}
          r="3"
          className={warns ? "fill-highlight-icon" : "fill-primary"}
        />
      )}
    </svg>
  );
}

const aboutSame = 1.25;

function Before({ usual, before, slower }: Pick<MergedThing, "usual" | "before" | "slower">) {
  if (slower) {
    const times = slower.times.toFixed(1);
    const words = `${slower.name}${slower.machine ? ` on ${slower.machine}` : ""} takes ${times} times as long as before`;
    return (
      <Tooltip content={words}>
        <span tabIndex={0} aria-label={words} role="note" className="text-appr-badge-fg">
          <span aria-hidden className="mr-1 text-[0.75em]">
            ▲
          </span>
          {times}×
        </span>
      </Tooltip>
    );
  }
  if (before === undefined) return <span aria-label="Too little to compare with">–</span>;
  const [low, high] = [usual, before].sort((a, b) => a - b);
  return high! <= low! * aboutSame || high! < 1 ? "same" : <>was {took(before)}</>;
}

const slowOnes = "1 in 20 takes longer than this";
const cell = "py-2 pl-3 text-right @lg:pl-6 whitespace-nowrap";
const head = `${cell} text-small font-normal text-muted`;

export function ThingsTable({
  things,
  columns,
  hours,
  range,
}: {
  things: readonly MergedThing[];
  columns: readonly Column[];
  hours: boolean;
  range: string;
}) {
  return (
    <div className="px-3.5">
      <table className="w-full border-collapse text-ui">
        <thead>
          <tr>
            <th scope="col" className="w-full">
              <span className="sr-only">What</span>
            </th>
            <th scope="col" className={head}>
              {range}
            </th>
            <th scope="col" className={head}>
              Usually
            </th>
            <th scope="col" className={`${head} hidden @lg:table-cell`}>
              <Tooltip content={slowOnes}>
                <span tabIndex={0}>
                  Slow ones<span className="sr-only">: {slowOnes}</span>
                </span>
              </Tooltip>
            </th>
            <th scope="col" className={head}>
              Before
            </th>
          </tr>
        </thead>
        <tbody>
          {things.map((thing) => (
            <tr key={thing.key}>
              <th scope="row" className="py-2 text-left font-normal">
                {thing.name}
              </th>
              <td className={cell}>
                <Line
                  line={thing.line}
                  usual={thing.usual}
                  columns={columns}
                  hours={hours}
                  warns={!!thing.slower}
                />
              </td>
              <td className={cell}>{took(thing.usual)}</td>
              <td className={`${cell} hidden @lg:table-cell`}>{took(thing.slow)}</td>
              <td className={`${cell} text-small text-muted`}>
                <Before usual={thing.usual} before={thing.before} slower={thing.slower} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
