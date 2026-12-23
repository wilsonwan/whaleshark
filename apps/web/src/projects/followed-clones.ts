import { repositoryAddress } from "@whaleshark/protocol";
import { useSyncExternalStore } from "react";
import { composerOf, focusComposer } from "../composer";
import { showView } from "../history";
import { newMachine, newSessionKey, selectTarget, writingNewSession } from "../new-session";
import type { Clone, CloneInput, Outcome, SessionSource } from "../sessions";
import { closeOverlaysTo, getOverlays, showAddedProject } from "../shell";

interface Followed {
  /** Clones that ran while this app was open. A failure among them is news. */
  seen: ReadonlySet<string>;
  /** Clones a person asked for here, whose project becomes the chosen one. */
  started: ReadonlySet<string>;
}

let followed: Followed = { seen: new Set(), started: new Set() };
let watched: string | null = null;
const listeners = new Set<() => void>();

function publish(next: Followed) {
  followed = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

const read = () => followed;

export const useFollowedClones = () => useSyncExternalStore(subscribe, read, read);

export function noteRunning(clones: readonly Clone[]) {
  const added = clones.filter((job) => job.state === "running" && !followed.seen.has(job.id));
  if (added.length)
    publish({ ...followed, seen: new Set([...followed.seen, ...added.map((job) => job.id)]) });
}

/** Marks the clone the Add project dialog shows. It goes to the project once that is there. */
export function watchClone(id: string) {
  watched = id;
  return () => {
    if (watched === id) watched = null;
  };
}

export async function beginClone(
  source: SessionSource,
  input: CloneInput,
): Promise<Outcome<string>> {
  const begun = await source.startClone(input);
  if (begun.ok)
    publish({
      seen: new Set(followed.seen).add(begun.value),
      started: new Set(followed.started).add(begun.value),
    });
  return begun;
}

/** The same clone again. A folder name the server chose is chosen anew where it can do that. */
export function sameClone(job: Clone, serverChooses: boolean): CloneInput {
  const address = repositoryAddress(job.url);
  const usual = address && "folder" in address ? address.folder : null;
  const chosenByServer =
    usual !== null &&
    job.name.startsWith(usual) &&
    /^(?:-\d+)?$/.test(job.name.slice(usual.length));
  return {
    url: job.url,
    parent: job.parent,
    ...(!(serverChooses && chosenByServer) && { name: job.name }),
  };
}

/** Closes the Add project dialog and leads to the project, chosen for the next session. */
export function goToProject(project: string, source: SessionSource) {
  selectTarget(source.machineId ?? newMachine(), project);
  if (getOverlays().addProject !== "elsewhere") return showAddedProject(project, source);
  showView({ kind: "new" });
  closeOverlaysTo(() => composerOf(newSessionKey));
  focusComposer(newSessionKey);
}

/** A clone asked for here is a project now. A new session being written keeps its own. */
export function finishClone(id: string, project: string, source: SessionSource) {
  const started = new Set(followed.started);
  if (!started.delete(id)) return;
  publish({ ...followed, started });
  if (watched === id && getOverlays().addProject !== null) goToProject(project, source);
  else if (!writingNewSession()) selectTarget(source.machineId ?? newMachine(), project);
}

export function resetFollowedClones() {
  watched = null;
  publish({ seen: new Set(), started: new Set() });
}
