import type { Params } from "@whaleshark/protocol";
import {
  MissionError,
  missionsOf,
  type Missions,
  type Session,
  type SessionSource,
} from "../../sessions";

const listedMs = 2000;

export interface Problem {
  text: string;
  code: string;
}

/** What went wrong, in words for the person. A session may have moved when the answer was lost. */
export function problemOf(problem: unknown): Problem {
  const code = problem instanceof MissionError ? problem.code : "";
  const text = problem instanceof Error ? problem.message : "That did not work.";
  const isLost = code === "lost" && text !== "Disconnected.";
  return {
    code,
    text: isLost ? "The connection was lost. The session may have moved already. Try again." : text,
  };
}

/** The id by which the server of a session names it. */
export const ownId = ({ id, machine }: Pick<Session, "id" | "machine">) =>
  id.startsWith(`${machine}/`) ? id.slice(machine.length + 1) : id;

function isListed(store: Missions, mission: string, thread: string) {
  const { threads } = store.snapshot();
  const detail = store.known(mission);
  const isInPlan = !!detail?.parts.some(({ id }) => id === thread);
  return isInPlan || (threads.has(thread) && (!detail || store.isOutdated(mission)));
}

function whenListed(
  source: SessionSource,
  store: Missions,
  { mission, thread, session }: { mission: string; thread: string; session: string },
) {
  const isThere = () => {
    const place = source.getState()?.sessions.find(({ id }) => id === session)?.mission;
    return place?.id === mission && place.part === thread && isListed(store, mission, thread);
  };
  return new Promise<void>((resolve) => {
    if (isThere()) return resolve();
    const end = () => {
      clearTimeout(timer);
      for (const stop of stops) stop();
      resolve();
    };
    const look = () => {
      if (isThere()) end();
    };
    const stops = [store.follow(mission)];
    const timer = setTimeout(end, listedMs);
    stops.push(store.subscribe(look), source.subscribe(look));
    look();
  });
}

/** Moves a session into a project, and gives its thread once the project lists that. */
export async function moveIn(
  source: SessionSource,
  mission: string,
  session: Pick<Session, "id" | "machine">,
  lowerMode: boolean,
): Promise<string> {
  const store = missionsOf(source, session.machine);
  if (!store) throw new MissionError("Disconnected.", "lost");
  const { thread } = await store.call("missions.addSession", {
    id: mission,
    session: ownId(session),
    ...(lowerMode && { lowerMode }),
  });
  await whenListed(source, store, { mission, thread, session: session.id });
  return thread;
}

/**
 * Makes one project, however often it is asked. When the answer was lost, it first looks for a
 * project with the name that was not there before.
 */
export function projectMaker(store: Missions) {
  let before: ReadonlySet<string> | undefined;
  let made: string | undefined;
  return async (params: Params<"missions.create">): Promise<string> => {
    if (made !== undefined) return made;
    const { rows } = store.snapshot();
    const known = before;
    const found =
      known &&
      [...rows.values()].find(
        ({ id, data }) => !known.has(id) && data.title === params.title && data.archivedAt === null,
      );
    if (found) return (made = found.id);
    try {
      const { mission } = await store.call("missions.create", params);
      return (made = mission.id);
    } catch (problem) {
      if (
        problem instanceof MissionError &&
        problem.code === "lost" &&
        problem.message !== "Disconnected."
      )
        before ??= new Set(rows.keys());
      throw problem;
    }
  };
}
