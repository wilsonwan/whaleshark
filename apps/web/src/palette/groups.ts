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

const sessionCommands = [
  "session.changes",
  "session.switchAgent",
  "git.commit",
  "git.openPullRequest",
  "session.stop",
];

/**
  The commands for the open session in the order shown, with Stop the agent last. `first` is false
  when Stop the agent is the only one, so the group goes below the others and is never preselected.
*/
export function sessionGroup<T extends { id: string }>(available: readonly T[]) {
  const commands = sessionCommands.flatMap((id) =>
    available.filter((command) => command.id === id),
  );
  return { commands, first: commands[0]?.id !== "session.stop" };
}
