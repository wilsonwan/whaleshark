import { readAwaySession } from "@whaleshark/protocol";
import { connected } from "./ready";
import type { SourceState } from "./data";
import type { Session } from "./model";

export interface Reached {
  id: string;
  serverId?: string;
}

/** The connection to the computer a choice names. Of several, one that `isUsable`, else the first. */
export function connectionTo<Row extends Reached>(
  computer: string,
  rows: readonly Row[],
  isUsable: (row: Row) => boolean,
): Row | undefined {
  const found = rows.filter((row) => row.id === computer || row.serverId === computer);
  return found.find(isUsable) ?? found[0];
}

type Machines = SourceState["machines"];

/** Names the starter of each session by the id it has in the app, also on another computer. */
export function startersAcross() {
  const kept = new WeakMap<Session, { machine: string; row: Session }>();
  return (row: Session, machines: Machines): Session => {
    const away = row.startedBy && readAwaySession(row.startedBy.slice(row.machine.length + 1));
    if (!away) return row;
    const machine = connectionTo(away.computer, machines, connected)?.id;
    if (machine === undefined) return row;
    let found = kept.get(row);
    if (found?.machine !== machine) {
      const startedBy = `${machine}/${away.session}`;
      kept.set(row, (found = { machine, row: { ...row, startedBy, startedOn: machine } }));
    }
    return found.row;
  };
}

/** What the app knows of a session that works on another computer for one here. */
export function sessionOn(
  state: SourceState | undefined,
  on: { computer: string; session: string } | undefined,
) {
  const machine = on && state && connectionTo(on.computer, state.machines, connected);
  const id = machine && `${machine.id}/${on.session}`;
  return { machine, session: id && state?.sessions.find((session) => session.id === id) };
}
