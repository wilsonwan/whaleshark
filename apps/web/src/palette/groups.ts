/**
  Cuts each group not in `expanded` to `limit` items and ends it with a `more` item that counts
  them all. Groups keep their order.
*/
export function limitGroups<T, M>(
  groups: readonly { value: string; items: readonly T[] }[],
  expanded: ReadonlySet<string>,
  more: (group: string, count: number) => M,
  limit = 5,
): { value: string; items: (T | M)[] }[] {
  return groups.map(({ value, items }) =>
    items.length <= limit || expanded.has(value)
      ? { value, items: [...items] }
      : { value, items: [...items.slice(0, limit), more(value, items.length)] },
  );
}
