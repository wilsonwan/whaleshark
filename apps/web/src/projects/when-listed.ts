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
