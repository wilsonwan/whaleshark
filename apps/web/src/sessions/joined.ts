import type { Project } from "./model";

/** One project as the person sees it, with the computers it is on. */
export interface JoinedProject {
  /** The same as long as the project is on any computer. */
  id: string;
  name: string;
  /** The project on each computer, at least one and at most one for each. */
  projects: readonly Project[];
  /** What it is known by on other computers. Absent for one that stays alone. */
  sharedKey?: string;
  address?: string;
  /** Whether the person keeps it apart from others with the same key. */
  apart?: true;
  archived?: true;
}

const joined = new WeakMap<readonly Project[], readonly JoinedProject[]>();

/** The projects of all computers, those that are the same one as one entry, in the order given. */
export function joinProjects(projects: readonly Project[]): readonly JoinedProject[] {
  const known = joined.get(projects);
  if (known) return known;
  const groups = new Map<string, Project[]>();
  for (const project of projects) {
    if (project.withoutFolder) continue;
    const key = joinKey(project);
    const group = groups.get(key);
    if (!group) groups.set(key, [project]);
    else if (group.some(({ machine }) => machine === project.machine))
      groups.set(project.id, [project]);
    else group.push(project);
  }
  const entries = [...groups].map(([id, group]): JoinedProject => {
    const { name, sharedKey, apart } = group[0]!;
    const address = group.find((project) => project.address !== undefined)?.address;
    return {
      id,
      name,
      projects: group,
      ...(sharedKey !== undefined && { sharedKey }),
      ...(address !== undefined && { address }),
      ...(apart && { apart }),
      ...(group.every((row) => row.archived) && { archived: true }),
    };
  });
  joined.set(projects, entries);
  return entries;
}

const joinKey = ({ id, sharedKey, apart }: Project) =>
  sharedKey === undefined || apart ? id : `shared:${sharedKey}`;

/** The entry that a project of one computer belongs to. */
export const entryOf = (projects: readonly Project[], id: string): JoinedProject | undefined =>
  joinProjects(projects).find((entry) => entry.projects.some((project) => project.id === id));

/** The project of an entry on one computer. */
export const projectOn = (entry: JoinedProject, machine: string): Project | undefined =>
  entry.projects.find((project) => project.machine === machine);

/** The entry with this id, or the one that has the project with it. */
export const entryNamed = (projects: readonly Project[], id: string): JoinedProject | undefined =>
  joinProjects(projects).find((entry) => entry.id === id) ?? entryOf(projects, id);
