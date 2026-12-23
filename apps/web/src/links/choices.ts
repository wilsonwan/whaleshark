import type { SessionPullLink } from "@whaleshark/protocol";
import type { Session, SessionSource } from "../sessions";
import { showToolsTab } from "../shell";
import { linkKey } from "./words";

/** What the tab shows: what fits the number of links, the list, or one pull request. */
export type Choice = "opening" | { list: true; from?: string } | { key: string };

const choices = new WeakMap<SessionSource, Map<string, Choice>>();
const listeners = new Set<() => void>();
const memoryOf = ({ machine, id }: Session) => `${machine}:${id}`;

export function choiceOf(source: SessionSource, session: Session): Choice {
  return choices.get(source)?.get(memoryOf(session)) ?? "opening";
}

export function setChoice(source: SessionSource, session: Session, choice: Choice) {
  const known = choices.get(source) ?? new Map<string, Choice>();
  choices.set(source, known);
  known.set(memoryOf(session), choice);
  for (const listener of listeners) listener();
}

export function subscribeChoices(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Opens one of a session's pull requests in the side panel. */
export function openPull(source: SessionSource, session: Session, pull: SessionPullLink) {
  const only = session.links?.pulls === 1;
  setChoice(source, session, only ? "opening" : { key: linkKey("pullRequest", pull) });
  showToolsTab("pull-request");
}
