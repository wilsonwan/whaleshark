import { renameComputer } from "../saved-settings";

export interface Reached {
  id: string;
  serverId?: string;
}

/** What saved choices name the computer at a connection by. */
export const computerOf = ({ id, serverId }: Reached) => serverId ?? id;

export const isConnected = ({ state }: { state: { state: string } }) => state.state === "connected";

/** The connection to the computer a choice names. Of several, one that `isUsable`, else the first. */
export function connectionTo<Row extends Reached>(
  computer: string,
  rows: readonly Row[],
  isUsable: (row: Row) => boolean,
): Row | undefined {
  const found = rows.filter((row) => row.id === computer || row.serverId === computer);
  return found.find(isUsable) ?? found[0];
}

/** One connection to each computer. */
export const oncePerComputer = <Row extends Reached>(
  rows: readonly Row[],
  isUsable: (row: Row) => boolean,
) => rows.filter((row) => connectionTo(computerOf(row), rows, isUsable) === row);

/** Stands for the computer of each session, where a choice names a computer. */
export const sessionComputer = "session";

/**
 * The id of the connection a choice of a computer leads to, or null for each session's own. A
 * choice not made yet is the computer the app runs on, when it `isFit`.
 */
export function chosenConnection<Row extends Reached & { kind?: string; local?: boolean }>(
  chosen: string | null,
  rows: readonly Row[],
  isUsable: (row: Row) => boolean,
  isFit = isUsable,
): string | null {
  if (chosen === sessionComputer) return null;
  if (chosen !== null) return connectionTo(chosen, rows, isUsable)?.id ?? chosen;
  const here = rows.find((row) => row.local ?? row.kind === "local");
  return here && isFit(here) ? here.id : null;
}

/**
 * Gives the choices saved for a connection to its server's id once that is known, and those of a
 * server that was replaced at the same connection to the new one.
 */
export function followServerIds(before: readonly Reached[], after: readonly Reached[]) {
  for (const { id, serverId } of after) {
    const previous = before.find((row) => row.id === id)?.serverId;
    if (serverId === undefined || serverId === previous) continue;
    renameComputer(id, serverId);
    if (previous && !after.some((row) => row.serverId === previous))
      renameComputer(previous, serverId);
  }
}
