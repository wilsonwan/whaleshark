import type { SessionSource, SourceChange, SourceState } from "./data";
import type { Project, Session } from "./model";

/*
  A source held in memory. It starts from a sample set and keeps its changes until the page
  reloads. Nothing is stored. Tests make their own, and change entities in it to drive the UI.
*/

export interface SampleSet {
  projects: readonly Project[];
  sessions: readonly Session[];
}

export interface MockSource extends SessionSource {
  /** Adds or replaces whole entities, as a server would report them. */
  put(entities: { projects?: readonly Project[]; sessions?: readonly Session[] }): void;
  /** Removes entities by id. */
  remove(ids: { projects?: readonly string[]; sessions?: readonly string[] }): void;
}

export function createMockSource(sample: SampleSet): MockSource {
  let state: SourceState = { projects: [...sample.projects], sessions: [...sample.sessions] };
  const listeners = new Set<(change: SourceChange) => void>();

  function publish(change: Partial<SourceChange>) {
    const full: SourceChange = {
      projects: change.projects ?? [],
      sessions: change.sessions ?? [],
      removedProjects: change.removedProjects ?? [],
      removedSessions: change.removedSessions ?? [],
    };
    const replace = <T extends { id: string }>(
      list: readonly T[],
      changed: readonly T[],
      removed: readonly string[],
    ) => {
      const byId = new Map(changed.map((entity) => [entity.id, entity]));
      const kept = list
        .filter((entity) => !removed.includes(entity.id))
        .map((entity) => byId.get(entity.id) ?? entity);
      const known = new Set(list.map((entity) => entity.id));
      return [...kept, ...changed.filter((entity) => !known.has(entity.id))];
    };
    state = {
      projects: replace(state.projects, full.projects, full.removedProjects),
      sessions: replace(state.sessions, full.sessions, full.removedSessions),
    };
    for (const listener of listeners) listener(full);
  }

  /** Applies a rule to one session and reports the whole session. */
  function update(id: string, change: (session: Session) => Session): Promise<void> {
    const session = state.sessions.find((candidate) => candidate.id === id);
    if (session) publish({ sessions: [change(session)] });
    return Promise.resolve();
  }

  return {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    pin: (id) => update(id, (session) => ({ ...session, pinnedAt: Date.now() })),
    unpin: (id) => update(id, (session) => ({ ...session, pinnedAt: null })),
    rename: (id, title) => update(id, (session) => ({ ...session, title: title.trim() })),
    snooze: (id, until) => update(id, (session) => ({ ...session, snoozedUntil: until })),
    wake: (id) => update(id, (session) => ({ ...session, snoozedUntil: null })),
    archive: (id) =>
      update(id, (session) => ({
        ...session,
        archivedAt: Date.now(),
        pinnedAt: null,
        snoozedUntil: null,
      })),
    unarchive: (id) => update(id, (session) => ({ ...session, archivedAt: null })),
    markRead: (id) => update(id, (session) => ({ ...session, unread: false })),
    markUnread: (id) => update(id, (session) => ({ ...session, unread: true })),
    put: ({ projects = [], sessions = [] }) => publish({ projects, sessions }),
    remove: ({ projects = [], sessions = [] }) =>
      publish({ removedProjects: projects, removedSessions: sessions }),
  };
}
