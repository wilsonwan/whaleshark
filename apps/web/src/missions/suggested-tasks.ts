import { missionLimits } from "@whaleshark/protocol";
import { MissionError, type Missions } from "../sessions";

interface Draft {
  /** The task that the change was made from. */
  base: string;
  text: string;
  /** Whether the task was changed elsewhere since. */
  isConflict: boolean;
}

/** The task of a suggested thread, as its box shows it. */
export interface TaskView {
  text: string;
  isChanged: boolean;
  isConflict: boolean;
  /** Why the text cannot be the task, or empty. */
  problem: string;
}

export function taskProblem(text: string): string {
  if (!/\S/u.test(text)) return "Write what the thread should do.";
  const over = Array.from(text).length - missionLimits.detail;
  return over > 0
    ? `The task is ${over} ${over === 1 ? "character" : "characters"} too long. It can have ${missionLimits.detail}.`
    : "";
}

export const problemWords = (problem: unknown) =>
  problem instanceof Error ? problem.message : "That did not work.";

/** The tasks of the suggested threads of a project, with what the person changed and did not save. */
export function suggestedTasks(store: Missions, mission: string, tell: () => void) {
  const drafts = new Map<string, Draft>();
  /** What was saved, until the project is read again. */
  const saved = new Map<string, { base: string; text: string }>();

  const partOf = (thread: string) => store.known(mission)?.parts.find((part) => part.id === thread);

  /** The task without what is not saved. Undefined while it is not known. */
  function task(thread: string) {
    const read = partOf(thread)?.detail;
    const own = saved.get(thread);
    return own && (read === undefined || read === own.base) ? own.text : read;
  }

  function isChanged(thread: string) {
    const draft = drafts.get(thread);
    return draft !== undefined && draft.text !== task(thread);
  }

  function undo(thread: string) {
    if (drafts.delete(thread)) tell();
  }

  return {
    isChanged,
    undo,
    view(thread: string): TaskView | undefined {
      const draft = drafts.get(thread);
      const text = draft?.text ?? task(thread);
      if (text === undefined) return undefined;
      const changed = isChanged(thread);
      return {
        text,
        isChanged: changed,
        isConflict: changed && draft!.isConflict,
        problem: changed ? taskProblem(text) : "",
      };
    },
    write(thread: string, text: string) {
      const now = task(thread) ?? "";
      const { base, isConflict } = drafts.get(thread) ?? { base: now, isConflict: false };
      if (text === now || text === base) drafts.delete(thread);
      else drafts.set(thread, { base, text, isConflict });
      tell();
    },
    /** Drops the own text for the one that was written elsewhere. */
    takeOther(thread: string) {
      undo(thread);
      store.retry(mission);
    },
    /**
     * Saves what the person changed, if anything. Returns why it could not, or null. `isForced`
     * writes over what was changed elsewhere.
     */
    async save(thread: string, isForced = false): Promise<string | null> {
      const draft = drafts.get(thread);
      if (!draft || !isChanged(thread)) return null;
      const { base, text } = draft;
      const problem = taskProblem(text);
      if (problem) return problem;
      try {
        await store.call("missions.changeTask", {
          id: mission,
          thread,
          task: text,
          ...(!isForced && { ifUnchanged: base }),
        });
      } catch (failure) {
        if (!(failure instanceof MissionError && failure.code === "conflict"))
          return problemWords(failure);
        const now = drafts.get(thread);
        if (now) drafts.set(thread, { ...now, isConflict: true });
        store.retry(mission);
        return "The task was changed elsewhere.";
      }
      const read = partOf(thread)?.detail;
      if (read !== undefined && read !== text && (isForced || read === base))
        saved.set(thread, { base: read, text });
      const now = drafts.get(thread);
      if (now?.text === text) drafts.delete(thread);
      else if (now) drafts.set(thread, { base: text, text: now.text, isConflict: false });
      tell();
      return null;
    },
    /** Forgets what the project has caught up with, and the texts of threads that have started. */
    look(hasStarted: (thread: string) => boolean) {
      for (const thread of drafts.keys()) if (hasStarted(thread)) drafts.delete(thread);
      for (const [thread, { base }] of saved) {
        const read = partOf(thread)?.detail;
        if (read !== undefined && read !== base) saved.delete(thread);
      }
    },
  };
}
export type SuggestedTasks = ReturnType<typeof suggestedTasks>;
