import type { Project, SessionSource } from "../sessions";

export const longestWaitMs = 5000;

/** The project once the source lists it, or undefined if that does not happen soon. */
export function whenListed(source: SessionSource, id: string): Promise<Project | undefined> {
  const find = () => source.getState()?.projects.find((project) => project.id === id);
  const listed = find();
  if (listed) return Promise.resolve(listed);
  return new Promise((resolve) => {
    const settle = (project: Project | undefined) => {
      stop();
      clearTimeout(timer);
      resolve(project);
    };
    const stop = source.subscribe(() => {
      const project = find();
      if (project) settle(project);
    });
    const timer = setTimeout(() => settle(undefined), longestWaitMs);
  });
}

/** Whether the person is still to say if agents may use what a new folder brings along. */
export async function asksForTrust(source: SessionSource, project: string, offersPlaces: boolean) {
  const listed = await whenListed(source, project);
  if (!offersPlaces || listed?.trust !== "ask") return false;
  const reply = await source.holdsSomethingToTrust(project);
  return reply.ok && reply.value;
}
