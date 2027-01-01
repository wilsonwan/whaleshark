import { repositoryAddress } from "@whaleshark/protocol";
import { useSyncExternalStore } from "react";
import { chooseTarget, newMachine, selectTarget, writingNewSession } from "../new-session";
import type { Clone, CloneInput, Outcome, SessionSource } from "../sessions";
import { closeAddProject, getOverlays } from "../shell";
import { resetIncoming } from "./incoming";
import { openSession } from "./open-session";

interface Followed {
  /** Clones that ran while this app was open. A failure among them is news. */
  seen: ReadonlySet<string>;
  /** Clones a person asked for here, whose project becomes the chosen one. */
  started: ReadonlySet<string>;
  /** Clones a form asked for, whose project joins that form and is never the chosen one. */
  forForm: ReadonlySet<string>;
}

const nothing = (): Followed => ({ seen: new Set(), started: new Set(), forForm: new Set() });
let followed = nothing();
let watched: { id: string; arrive: (project: string) => void } | null = null;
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

/** Marks the clone the Add project dialog shows, which hears of its project. */
export function watchClone(id: string, arrive: (project: string) => void) {
  const mine = { id, arrive };
  watched = mine;
  return () => {
    if (watched === mine) watched = null;
  };
}

export async function beginClone(
  source: SessionSource,
  input: CloneInput,
  isForForm = false,
  incoming = false,
): Promise<Outcome<string>> {
  const begun = await source.startClone(input);
  if (begun.ok) {
    const asked = isForForm ? "forForm" : "started";
    publish({
      ...followed,
      seen: new Set(followed.seen).add(begun.value),
      ...(!incoming && { [asked]: new Set(followed[asked]).add(begun.value) }),
    });
  }
  return begun;
}

/** Whether a form asked for the clone. */
export const isForForm = (id: string) => followed.forForm.has(id);

/** Clones a repository to where clones go on the source's computer. */
export async function cloneRepository(
  source: SessionSource,
  { url, name }: { url: string; name: string },
  {
    serverChooses,
    isForForm,
    incoming,
  }: { serverChooses: boolean; isForForm?: boolean; incoming?: boolean },
): Promise<Outcome<string>> {
  if (serverChooses) return beginClone(source, { url }, isForForm, incoming);
  const home = await source.listFolder({ hidden: false });
  return home.ok
    ? beginClone(source, { url, name, parent: home.value.home }, isForForm, incoming)
    : home;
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
  const { addProject } = getOverlays();
  if (addProject !== "start" && addProject !== "ready")
    return openSession(project, source.machineId);
  chooseTarget(source.machineId ?? newMachine(), project);
  closeAddProject();
}

/** A clone asked for here is a project now. A new session being written keeps its own. */
export function finishClone(id: string, project: string, source: SessionSource) {
  const started = new Set(followed.started);
  if (!started.delete(id)) return;
  publish({ ...followed, started });
  if (watched?.id === id && getOverlays().addProject !== null) watched.arrive(project);
  else if (!writingNewSession() && !writingNewSession(source.machineId))
    selectTarget(source.machineId ?? newMachine(), project);
}

export function resetFollowedClones() {
  watched = null;
  resetIncoming();
  publish(nothing());
}
