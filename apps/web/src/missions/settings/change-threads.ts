import type { MissionAgent } from "@whaleshark/protocol";
import { useSyncExternalStore } from "react";
import type { Session, SessionSource } from "../../sessions";
import { chosenModel } from "../../agent-line";
import type { Thread } from "../threads";

/** A thread whose own session can get another model. */
export interface OpenThread {
  title: string;
  /** Its session, by its id in the source. */
  session: string;
}

interface Work {
  /** How many are being changed. Zero when nothing runs. */
  running: number;
  worker: MissionAgent;
  failed: readonly (OpenThread & { reason: string })[];
}

/** So many threads are changed at the same time. */
const atOnce = 3;
const works = new Map<string, Work>();
const listeners = new Set<() => void>();

function set(project: string, work: Work | undefined) {
  if (work) works.set(project, work);
  else works.delete(project);
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** What is done with the open threads of a project, also after its settings were closed. */
export const useThreadsWork = (project: string) =>
  useSyncExternalStore(subscribe, () => works.get(project));

const isOpen = ({ state, session }: Thread) =>
  session !== null && state !== "resolved" && state !== "archived" && state !== "suggested";

/** The open threads that work with another model than new ones, and how many have another agent. */
export function otherThreads(
  threads: readonly Thread[],
  sessionOf: (id: string | null) => Session | undefined,
  { agent, model, thinkingLevel }: MissionAgent,
) {
  const others: OpenThread[] = [];
  let ofOtherAgents = 0;
  for (const thread of threads) {
    const session = isOpen(thread) ? sessionOf(thread.session) : undefined;
    if (!session || session.archivedAt !== null) continue;
    if (session.agent !== agent) ofOtherAgents++;
    else if (
      chosenModel(agent, session.model) !== chosenModel(agent, model) ||
      (session.thinkingLevel ?? null) !== thinkingLevel
    )
      others.push({ title: thread.title, session: session.id });
  }
  return { others, ofOtherAgents };
}

/** Gives the sessions of threads another model, a few at a time. */
export async function changeThreads(
  project: string,
  source: SessionSource,
  threads: readonly OpenThread[],
  worker: MissionAgent,
) {
  if (works.get(project)?.running) return;
  set(project, { running: threads.length, worker, failed: [] });
  const left = [...threads];
  const failed: Work["failed"][number][] = [];
  async function next(): Promise<void> {
    const thread = left.shift();
    if (!thread) return;
    try {
      const outcome = await source.setModel(thread.session, worker.model, worker.thinkingLevel);
      if (!outcome.ok) failed.push({ ...thread, reason: outcome.failure.message });
    } catch {
      failed.push({ ...thread, reason: "That did not work." });
    }
    return next();
  }
  await Promise.all(Array.from({ length: atOnce }, next));
  set(project, failed.length ? { running: 0, worker, failed } : undefined);
}
