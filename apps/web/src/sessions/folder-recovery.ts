import { messageKeysFeature, sessionFolderRecoveryFeature } from "@whaleshark/protocol";
import { useSyncExternalStore } from "react";
import { useSource, type SessionSource } from "./data";
import { newKey } from "./message-key";
import type { Session } from "./model";
import { hasFeature, ready } from "./ready";

type Attempt =
  | { kind: "turn"; end: string; retry?: ((key: string) => Promise<string | null>) | undefined }
  | { kind: "draft"; original: () => boolean; clearError: () => void };

interface Recovery {
  project: string;
  path: string;
  attempt: Attempt;
  phase: "looking" | "missing" | "ready" | "sending" | "sent";
  key: string;
  progress?: string;
  answer?: string;
  problem?: string;
}

export function canRecover(source: SessionSource, session: Session) {
  return (
    !session.parent &&
    !session.worktree &&
    session.state !== "working" &&
    session.state !== "needs-you" &&
    session.archivedAt === null &&
    hasFeature(source.getConnection(), sessionFolderRecoveryFeature)
  );
}

export function folderBlocked(state: Recovery | null) {
  return state?.phase === "missing" || state?.phase === "looking" || state?.phase === "sending";
}

export class FolderRecovery {
  #listeners = new Set<() => void>();
  #state: Recovery | null = null;
  #stop?: () => void;
  #siblings: Map<string, FolderRecovery>;

  constructor(siblings: Map<string, FolderRecovery>) {
    this.#siblings = siblings;
  }

  read = () => this.#state;
  subscribe = (listener: () => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };

  #set(state: Recovery | null) {
    if (state === this.#state) return;
    if (state?.key !== this.#state?.key || !folderBlocked(state)) {
      this.#stop?.();
      this.#stop = undefined;
    }
    this.#state = state;
    for (const notify of this.#listeners) notify();
  }

  async inspect(source: SessionSource, session: Session, attempt: Attempt) {
    const project = source.getState()?.projects.find(({ id }) => id === session.project);
    if (
      !project ||
      project.withoutFolder ||
      !canRecover(source, session) ||
      !ready(source.getConnection())
    )
      return;
    const looking: Recovery = {
      phase: "looking",
      attempt,
      path: project.path,
      project: project.id,
      key: newKey(),
    };
    this.#set(looking);
    const changes = source.subscribe(({ sessions, projects, deletedSessions }) => {
      const row = sessions.find(({ id }) => id === session.id);
      if (deletedSessions?.includes(session.id) || (row && !canRecover(source, row))) {
        this.#set(null);
        return;
      }
      const folder = projects.find(({ id }) => id === project.id);
      if (
        (row && row.project !== project.id) ||
        (folder && folder.path !== project.path) ||
        (this.#state?.phase === "missing" && folder?.folderMissing === false)
      )
        this.recovered();
    });
    const connection = source.subscribeConnection(() => {
      if (ready(source.getConnection()) && !canRecover(source, session)) this.#set(null);
    });
    this.#stop = () => {
      changes();
      connection();
    };
    const reply = await source.projectMissing(project.id);
    if (this.#state !== looking) return;
    this.#set(reply.ok && reply.value ? { ...looking, phase: "missing" } : null);
  }

  observe(
    source: SessionSource,
    session: Session,
    end: string | undefined,
    retry?: (key?: string) => Promise<string | null>,
  ) {
    const state = this.#state;
    if (!canRecover(source, session)) {
      this.#set(null);
      return;
    }
    if (
      state?.attempt.kind === "draft" ||
      (state?.attempt.kind === "turn" && state.attempt.end === end)
    ) {
      return;
    }
    if (!end) this.#set(null);
    else
      void this.inspect(source, session, {
        kind: "turn",
        end,
        retry:
          retry &&
          ((key) =>
            retry(hasFeature(source.getConnection(), messageKeysFeature) ? key : undefined)),
      });
  }

  begin(key: string, progress: string) {
    const state = this.#state;
    if (state?.phase !== "missing" || state.key !== key || state.progress) return false;
    this.#set({ ...state, progress, answer: undefined });
    return true;
  }

  finish(key: string, answer?: string) {
    const state = this.#state;
    if (state?.phase === "missing" && state.key === key)
      this.#set({ ...state, progress: undefined, answer });
  }

  found(key: string) {
    const state = this.#state;
    if (state?.key !== key) return;
    for (const other of this.#siblings.values()) {
      const current = other.read();
      if (current?.project === state.project && current.path === state.path) other.recovered();
    }
  }

  report(key: string, problem: string) {
    if (this.#state?.key === key) this.#set({ ...this.#state, problem });
  }

  recovered() {
    const state = this.#state;
    if (!state || (state.phase !== "missing" && state.phase !== "looking")) return;
    if (state.attempt.kind === "draft") state.attempt.clearError();
    this.#set({ ...state, phase: "ready", progress: undefined, answer: undefined });
  }

  sentDraft() {
    if (this.#state?.attempt.kind === "draft") this.#set(null);
  }

  async resume() {
    const state = this.#state;
    if (state?.phase !== "ready" || state.attempt.kind !== "turn" || !state.attempt.retry) return;
    const sending: Recovery = { ...state, phase: "sending" };
    this.#set(sending);
    const problem = await state.attempt.retry(state.key);
    if (this.#state === sending)
      this.#set(problem ? { ...state, problem } : { ...state, phase: "sent" });
    return problem;
  }
}

const computers = new WeakMap<SessionSource, Map<string, FolderRecovery>>();

export function folderRecovery(source: SessionSource, session: Session) {
  const owner = source.forMachine?.(session.machine) ?? source;
  let sessions = computers.get(owner);
  if (!sessions) computers.set(owner, (sessions = new Map<string, FolderRecovery>()));
  let recovery = sessions.get(session.id);
  if (!recovery) sessions.set(session.id, (recovery = new FolderRecovery(sessions)));
  return recovery;
}

export function useFolderRecovery(session: Session) {
  const recovery = folderRecovery(useSource(), session);
  return { recovery, state: useSyncExternalStore(recovery.subscribe, recovery.read) };
}
