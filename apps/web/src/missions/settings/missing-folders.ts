import { useEffect, useMemo, useState } from "react";
import type { Mission } from "@whaleshark/protocol";
import {
  type Project as Folder,
  type SessionSource,
  useConnection,
  useSource,
} from "../../sessions";
import { useOrderedFolders } from "../../folder-pins";

/** A folder of the project: with its row, or only by its id while that is not listed. */
export interface PlaceToWork {
  /** Its id on the computer of the project. */
  id: string;
  /** Its id in the source. */
  whole: string;
  row: Folder | undefined;
}

const wholeOf = (source: SessionSource, machine: string, id: string) =>
  source.forMachine ? `${machine}/${id}` : id;

/** The folders of a project besides its private one, and the others that its computer has. */
export function usePlaces(machine: string, { folders, standIn }: Mission) {
  const source = useSource();
  const rows = useOrderedFolders()?.projects;
  return useMemo(() => {
    const here = rows?.filter((row) => !source.forMachine || row.machine === machine) ?? [];
    const places = folders.map((id): PlaceToWork => {
      const whole = wholeOf(source, machine, id);
      return { id, whole, row: here.find((row) => row.id === whole) };
    });
    const isPrivate = ({ id, row }: PlaceToWork) =>
      row?.withoutFolder === true || (standIn?.includes("folder") === true && id === folders[0]);
    const used = new Set(places.map(({ whole }) => whole));
    return {
      places: places.filter((place) => !isPrivate(place)),
      others: here.filter((row) => !row.withoutFolder && !used.has(row.id)),
    };
  }, [source, rows, machine, folders, standIn]);
}

/** The folders, by their ids in the source, that are not at their places on the computer any more. */
export function useMissingFolders(places: readonly PlaceToWork[]) {
  const source = useSource();
  const connection = useConnection();
  const [missing, setMissing] = useState<ReadonlySet<string>>(new Set());
  const [round, setRound] = useState(0);
  const ids = places.map(({ whole }) => whole).join("\n");
  useEffect(() => {
    let isLeft = false;
    const wanted = ids ? ids.split("\n") : [];
    void Promise.all(
      wanted.map(async (id) => {
        const reply = await source.projectMissing(id);
        return reply.ok && reply.value ? [id] : [];
      }),
    ).then((found) => {
      if (!isLeft) setMissing(new Set(found.flat()));
    });
    return () => {
      isLeft = true;
    };
  }, [source, connection, ids, round]);
  return { missing, lookAgain: () => setRound((before) => before + 1) };
}
