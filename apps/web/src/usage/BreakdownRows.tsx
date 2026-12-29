import {
  memo,
  useCallback,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import { AgentMark } from "../agent-line";
import { Input } from "../ui/Input";
import { cx } from "../ui/classes";
import { Bar } from "./Bar";
import type { BreakdownRow } from "./breakdown";
import type { Figures } from "./report";

const fullList = 40;
const page = 7;
const margin = 4;
const space = (rows: number) => `calc(var(--spacing) * ${rows * 12})`;

function stride(box: HTMLElement) {
  return box.querySelector("[role=row]")?.getBoundingClientRect().height || 48;
}

function destination(key: string, at: number, count: number) {
  switch (key) {
    case "ArrowUp":
      return at - 1;
    case "ArrowDown":
      return at + 1;
    case "PageUp":
      return at - page;
    case "PageDown":
      return at + page;
    case "Home":
      return 0;
    case "End":
      return count - 1;
  }
}

const FigureRow = memo(function FigureRow({
  item,
  amount,
  share,
  agent,
}: {
  item: BreakdownRow;
  amount: string;
  share: number;
  agent?: string;
}) {
  return (
    <>
      <div className="flex items-center gap-2.5">
        {item.agent && <AgentMark agent={item.agent} />}
        <span className="min-w-0 flex-1 truncate" title={item.name}>
          {item.name}
        </span>
        <span className="font-medium">{amount}</span>
      </div>
      <Bar share={share} agent={item.agent ?? agent} />
    </>
  );
});

interface Props {
  rows: BreakdownRow[];
  showTokens: boolean;
  value: (row: Figures, showTokens: boolean) => string;
  nameOf: (agent: string) => string;
  agent?: string;
}

export function BreakdownRows({ rows, showTokens, value, agent, nameOf }: Props) {
  const id = useId();
  const grid = useRef<HTMLDivElement>(null);
  const [search, setSearch] = useState("");
  const [searching, setSearching] = useState(false);
  const [start, scroll] = useState(0);
  const [cursor, move] = useState<string>();
  const anchor = useRef<{ key: string; offset: number } | undefined>(undefined);
  const term = search.trim().toLocaleLowerCase();
  const found = useMemo(
    () =>
      term
        ? rows.filter(
            (row) =>
              row.name.toLocaleLowerCase().includes(term) ||
              (row.agent && nameOf(row.agent).toLocaleLowerCase().includes(term)),
          )
        : rows,
    [rows, term, nameOf],
  );
  const metric = showTokens ? "tokens" : "cost";
  const max = Math.max(1, rows[0]?.[metric] ?? 0);
  const first = Math.max(0, Math.min(start, found.length - 1));
  const long = found.length > fullList;
  const from = long ? Math.max(0, first - margin) : 0;
  const end = long ? Math.min(found.length, first + page + margin) : found.length;
  const visible = found.slice(from, end);
  const chosen = visible.findIndex((item) => item.key === cursor);
  const active = from + chosen >= first && from + chosen < first + page ? from + chosen : first;

  const position = useCallback(
    (box: HTMLDivElement) => {
      const height = stride(box);
      const top = Math.max(0, Math.min(found.length - 1, Math.floor(box.scrollTop / height)));
      const focused = document.activeElement === box;
      let index = top;
      if (focused && cursor) {
        for (let i = top; i < top + page; i++) if (found[i]?.key === cursor) index = i;
      }
      const row = found[index];
      anchor.current =
        row && (box.scrollTop || focused)
          ? { key: row.key, offset: index * height - box.scrollTop }
          : undefined;
      scroll(top);
    },
    [found, cursor],
  );
  useLayoutEffect(() => {
    const box = grid.current;
    if (!box) return;
    const before = anchor.current;
    if (before) {
      const index = found.findIndex((row) => row.key === before.key);
      if (index >= 0) box.scrollTop = Math.max(0, index * stride(box) - before.offset);
    }
    position(box);
  }, [found, position]);

  function keyDown(event: KeyboardEvent<HTMLDivElement>) {
    const next = destination(event.key, active, found.length);
    if (next === undefined || !found.length) return;
    event.preventDefault();
    const index = Math.max(0, Math.min(next, found.length - 1));
    const box = event.currentTarget;
    const height = stride(box);
    const top = index * height;
    const bottom = top + height - (box.clientHeight || 320);
    box.scrollTop = Math.max(bottom, Math.min(top, box.scrollTop));
    position(box);
    move(found[index]!.key);
  }

  return (
    <>
      {(rows.length > fullList || search || searching) && (
        <div className="mt-2 flex items-center gap-2">
          <Input
            type="search"
            aria-label="Search breakdown"
            placeholder="Search breakdown"
            value={search}
            onFocus={() => setSearching(true)}
            onBlur={() => setSearching(false)}
            onChange={(event) => {
              anchor.current = undefined;
              if (grid.current) grid.current.scrollTop = 0;
              move(undefined);
              scroll(0);
              setSearch(event.currentTarget.value);
            }}
          />
          <span aria-live="polite" className="shrink-0 text-small text-muted">
            {term && (found.length ? `${found.length} of ${rows.length}` : "No matches")}
          </span>
        </div>
      )}
      <div
        role="grid"
        ref={grid}
        aria-label="Usage breakdown"
        aria-readonly
        aria-rowcount={found.length}
        aria-colcount={1}
        aria-activedescendant={found.length ? id + active : undefined}
        tabIndex={found.length ? 0 : -1}
        onKeyDown={keyDown}
        onScroll={(event) => position(event.currentTarget)}
        className="group mt-2 max-h-80 overflow-auto rounded-row [overflow-anchor:none]"
      >
        <div
          role="rowgroup"
          style={{ paddingTop: space(from), paddingBottom: space(found.length - end) }}
        >
          {visible.map((item, i) => {
            const index = from + i;
            const amount = value(item.row, showTokens);
            const prefix = item.agent ? nameOf(item.agent) + " " : "";
            return (
              <div
                key={item.key}
                role="row"
                aria-rowindex={index + 1}
                className={index + 1 === found.length ? "h-8" : "h-12"}
              >
                <div
                  role="gridcell"
                  id={id + index}
                  aria-label={prefix + item.name + " " + amount + (showTokens ? " tokens" : "")}
                  onClick={() => move(item.key)}
                  className={cx("rounded-row", index === active && "group-focus-visible:bg-hover")}
                >
                  <FigureRow item={item} amount={amount} share={item[metric] / max} agent={agent} />
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </>
  );
}
