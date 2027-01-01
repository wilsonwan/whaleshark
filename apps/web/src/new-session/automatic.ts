import { useCallback, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { folderAgentEnabled } from "../agents";
import { type LinkedComputers, useLinked } from "../hub";
import {
  entryOf,
  newKey,
  projectOn,
  ready,
  splitId,
  type SessionSource,
  type SourceState,
  type StartRequest,
} from "../sessions";

export interface Seat {
  source: SessionSource;
  request: StartRequest;
}

type Machine = SourceState["machines"][number];

const noSubscription = () => () => {};
const nothing = () => undefined;

/** The connected computers that have the project of a new session, by the ids of their servers. */
function seatsOf(state: SourceState | undefined, project: string | null) {
  const entry = project === null ? undefined : entryOf(state?.projects ?? [], project);
  const seats = new Map<string, { machine: Machine; project: string }>();
  for (const machine of state?.machines ?? []) {
    const there = entry && projectOn(entry, machine.id);
    if (
      there &&
      !there.archived &&
      machine.serverId !== undefined &&
      machine.active &&
      ready(machine.connection)
    )
      seats.set(machine.serverId, { machine, project: there.id });
  }
  return seats;
}

/** What only the computer has that the message is written on. */
const staysHome = ({ attachments, worktree, ultracode, copilotAgent, contextTier }: StartRequest) =>
  !!copilotAgent ||
  !!contextTier ||
  !!attachments?.length ||
  !!ultracode ||
  (!!worktree && worktree.base.kind !== "remote");

/**
 * Leaves it to the computers where a new session starts. Undefined while none of those that have the
 * project shares its work.
 */
export function useAutomatic(
  source: SessionSource,
  state: SourceState | undefined,
  project: string | null,
  requestInputs: readonly unknown[],
) {
  const linked = useLinked();
  const picture = useSyncExternalStore<ReturnType<LinkedComputers["picture"]> | undefined>(
    linked?.subscribe ?? noSubscription,
    linked?.picture ?? nothing,
  );
  const [place, setPlace] = useState<number | null>(null);
  const [isSeeking, setSeeking] = useState(false);
  const search = useRef<() => void>(undefined);
  const stop = useCallback(() => {
    search.current?.();
    search.current = undefined;
    setPlace(null);
    setSeeking(false);
  }, []);

  const { forMachine } = source;
  const seats = seatsOf(state, project);
  const shares = (computer: string) => !!picture?.states.get(computer)?.shares;
  const own = [...seats].find(([, { machine }]) => machine.id === source.machineId)?.[0];
  const asked = own !== undefined && shares(own) ? own : [...seats.keys()].find(shares);
  const available = !!linked && !!forMachine && asked !== undefined;
  useLayoutEffect(() => stop, [project, requestInputs, available, stop]);
  if (!available) return undefined;

  /** Undefined when the person stopped it, and a text when no computer can take it. */
  async function find(request: StartRequest): Promise<Seat | string | undefined> {
    if (staysHome(request)) return { source, request };
    let mine!: () => void;
    const stopped = new Promise<void>((resolve) => (mine = resolve));
    search.current = mine;
    setSeeking(true);
    const computer = seats.get(asked!)!;
    const disconnected = "The connection ended before a computer was chosen.";
    const wanted = {
      ticket: newKey(),
      project: splitId(computer.project)!.id,
      agent: request.agent,
      among: [...seats].flatMap(([id, seat]) => {
        const state = forMachine!(seat.machine.id).getState();
        const folder = state?.projects.find((row) => row.id === seat.project);
        return folderAgentEnabled(state?.settings, folder, request.agent) ? [id] : [];
      }),
    };
    for (;;) {
      const answer = await Promise.race([linked!.choose(asked!, wanted), stopped]);
      if (search.current !== mine)
        return ready(source.getConnection()) &&
          ready(forMachine!(computer.machine.id).getConnection())
          ? undefined
          : disconnected;
      if (answer?.state === "waiting") {
        setPlace(answer.place);
        continue;
      }
      stop();
      if (!answer) return disconnected;
      if (answer.state === "none") return answer.message;
      const seat = seats.get(answer.computer);
      if (!seat) return "The chosen computer is not connected.";
      return {
        source: forMachine!(seat.machine.id),
        request: { ...request, project: seat.project },
      };
    }
  }

  return { find, stop, isSeeking, place };
}
