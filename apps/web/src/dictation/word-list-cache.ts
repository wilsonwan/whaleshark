import type { Result } from "@whaleshark/protocol";
import { appFailures, failed, type Outcome } from "../sessions/project-actions";
import type { WordList } from "./source";

type Project = string | null;
type Reply = Outcome<Result<"dictation.wordList">>;
interface List {
  listeners: Set<() => void>;
  snapshot: Reply | null;
  pending?: Promise<Reply>;
  dirty: boolean;
}

export function wordListCache(read: (project: Project) => Promise<Reply>) {
  const lists = new Map<Project, List>();

  function changed(project: Project) {
    const list = lists.get(project);
    if (!list) return;
    if (list.pending) {
      list.dirty = true;
      return;
    }
    const pending = read(project);
    list.pending = pending;
    void pending.then((reply) => {
      if (list.pending !== pending) return;
      list.pending = undefined;
      if (!list.listeners.size) {
        lists.delete(project);
        return;
      }
      if (list.dirty) {
        list.dirty = false;
        changed(project);
        return;
      }
      list.snapshot =
        reply.ok && reply.value.project !== project ? failed(appFailures.invalid) : reply;
      for (const listener of list.listeners) listener();
    });
  }

  function wordList(project: Project): WordList {
    return {
      snapshot: () => lists.get(project)?.snapshot ?? null,
      subscribe(listener) {
        const list: List = lists.get(project) ?? {
          snapshot: null,
          listeners: new Set(),
          dirty: false,
        };
        lists.set(project, list);
        list.listeners.add(listener);
        if (!list.snapshot && !list.pending) changed(project);
        return () => {
          list.listeners.delete(listener);
          if (!list.listeners.size) {
            list.snapshot = null;
            if (!list.pending) lists.delete(project);
          }
        };
      },
      refresh: () => changed(project),
    };
  }

  function reset() {
    for (const [project, list] of lists) {
      list.pending = undefined;
      list.dirty = false;
      list.snapshot = null;
      if (!list.listeners.size) lists.delete(project);
      else {
        changed(project);
        for (const listener of list.listeners) listener();
      }
    }
  }
  return { wordList, changed, reset };
}
