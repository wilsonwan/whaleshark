import { isRecord, keptOnDevice } from "./kept";

/** The sessions of a line that was put away, with the last activity that each had then. */
type PutAway = Record<string, number>;

/** So many projects are remembered, the last ones first. */
const keptProjects = 50;

const lines = keptOnDevice("whaleshark.pauseLines", (stored) => {
  const projects = isRecord(stored) && isRecord(stored.projects) ? stored.projects : {};
  return {
    projects: Object.fromEntries(
      Object.entries(projects).filter((entry): entry is [string, PutAway] => isRecord(entry[1])),
    ),
  };
});

export const usePutAway = (project: string): PutAway | undefined => lines.use().projects[project];

export function putAway(project: string, sessions: PutAway) {
  const { [project]: _, ...others } = lines.read().projects;
  const kept = Object.entries(others).slice(0, keptProjects - 1);
  lines.keep({ projects: Object.fromEntries([[project, sessions], ...kept]) });
}

/** Lets the line of a project come back, as another pause has begun. */
export function forgetPutAway(project: string) {
  const { [project]: known, ...projects } = lines.read().projects;
  if (known) lines.keep({ projects });
}
