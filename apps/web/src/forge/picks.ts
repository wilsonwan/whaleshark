import { useState } from "react";
import { rowsBetween } from "../sessions";
import { isOver, mostAtOnce, pullKey, useClosing, type PullToClose } from "./closing";
import type { Grouped } from "./groups";
import type { Listed } from "./ListRow";

interface Ticks {
  pulls: ReadonlyMap<string, PullToClose>;
  /** Where a range begins. */
  from?: string;
  /** Whether the last tick was refused, because there are as many as can be. */
  full?: boolean;
}
const none: Ticks = { pulls: new Map() };

function pullOf({ row, project, address, repository }: Listed): PullToClose | undefined {
  if (!address || !("checks" in row) || (row.state !== "open" && row.state !== "draft")) return;
  const key = pullKey(repository, row.number);
  if (isOver(key, row.updatedAt)) return;
  return { key, project, repository: address, number: row.number, title: row.title };
}

/**
  The pull requests of a list that are ticked. They belong to what `scope` says the list shows, and
  each is dropped once the list, when it is `settled`, no longer has it open.
*/
export function usePicks({
  groups,
  scope,
  settled,
}: {
  groups: readonly Grouped<Listed>[];
  scope: unknown;
  settled: boolean;
}) {
  useClosing();
  const [ticks, setTicks] = useState(none);
  const [before, setBefore] = useState(scope);
  const rows = groups.flatMap(({ items }) => items);
  const order = rows.map(({ key }) => key);
  const offered = new Map(rows.map((item) => [item.key, pullOf(item)]));
  const open = new Map(
    [...offered.values()].flatMap((pull) => (pull ? [[pull.key, pull] as const] : [])),
  );
  const listed = new Set(
    rows.flatMap(({ row, repository }) => ("checks" in row ? pullKey(repository, row.number) : [])),
  );
  /** Whether the list shows it as open, or has not read again whether it does. */
  const stays = ({ key }: Pick<PullToClose, "key">) =>
    open.has(key) || (!settled && !listed.has(key));
  let current = ticks;
  if (scope !== before) {
    setBefore(scope);
    current = none;
  } else if ([...ticks.pulls.values()].some((pull) => !stays(pull)))
    current = {
      ...ticks,
      full: false,
      pulls: new Map([...ticks.pulls].filter(([, pull]) => stays(pull))),
    };
  if (current !== ticks) setTicks(current);

  const { pulls } = current;
  const beginning = () => {
    if (current.from && pulls.has(current.from)) return current.from;
    return [...pulls.keys()].at(-1);
  };
  const rowOf = (key: string | undefined) =>
    key && order.find((row) => offered.get(row)?.key === key);
  function clear() {
    setTicks(none);
  }
  function toggle(row: string) {
    const pull = offered.get(row);
    if (!pull) return;
    const next = new Map(pulls);
    if (next.delete(pull.key)) return setTicks({ pulls: next, from: current.from });
    if (next.size >= mostAtOnce) return setTicks({ ...current, full: true });
    setTicks({ pulls: next.set(pull.key, pull), from: pull.key });
  }
  /** Ticks from where the last tick was, or else from `start`, to `row`. Returns whether all of it fit. */
  function extend(row: string, start: string) {
    const from = rowOf(beginning()) ?? (order.includes(start) ? start : row);
    const between = rowsBetween(order, from, row);
    if (order.indexOf(row) < order.indexOf(from)) between.reverse();
    const range = between.flatMap((each) => offered.get(each) ?? []);
    const kept = range.slice(0, mostAtOnce);
    const full = range.length > kept.length;
    setTicks({ pulls: new Map(kept.map((pull) => [pull.key, pull])), from: kept[0]?.key, full });
    return !full;
  }
  return {
    /** In the order of the list, and those being read again after them. */
    pulls: [
      ...[...open.values()].filter(({ key }) => pulls.has(key)),
      ...[...pulls.values()].filter(({ key }) => !open.has(key)),
    ].map((pull) => ({ ...pulls.get(pull.key)!, title: pull.title })),
    full: !!current.full,
    /** Whether each of them is in the list now. */
    shown: [...pulls.keys()].every((key) => open.has(key)),
    has: (row: string) => pulls.has(offered.get(row)?.key ?? ""),
    canPick: (row: string) => !!offered.get(row),
    listed: (key: string) => listed.has(key),
    stays,
    next: (row: string, by: 1 | -1) => order[order.indexOf(row) + by],
    clear,
    toggle,
    extend,
  };
}
export type Picks = ReturnType<typeof usePicks>;
