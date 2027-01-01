import { useSyncExternalStore } from "react";
import {
  composerOf,
  draftFor,
  focusComposer,
  isCurrentDraft,
  keepTried,
  machineOf,
} from "../composer";
import { continueIn } from "../conversation";
import { currentView, getHistory, showView } from "../history";
import {
  chooseTarget,
  giveToSession,
  goneText,
  memoryFor,
  newMachine,
  newSessionKey,
  rememberFor,
  requestStart,
  sortStarted,
} from "../new-session";
import {
  type Clone,
  type Outcome,
  openSession,
  ready,
  type SessionSource,
  type StartRequest,
  whenListed,
} from "../sessions";
import { closeOverlaysTo, overlayOpen } from "../shell";
import { asksForTrust } from "./when-listed";

interface Waiting {
  request: Omit<StartRequest, "project">;
  revision: object;
  text: string;
}

export interface Incoming {
  machine: string;
  target: object;
  id: string;
  name: string;
  since: number;
  changed: number;
  job?: Clone;
  unknown?: boolean;
  waiting?: Waiting;
  trust?: string;
  checking?: object;
  starting?: boolean;
  decided?: boolean;
  retrying?: boolean;
  previousAttempt?: { id: string; connection: object };
  failure?: string;
}

const drafts = new Map<object, Incoming>();
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function publish(target: object, next?: Incoming) {
  if (next) drafts.set(target, next);
  else drafts.delete(target);
  for (const listener of listeners) listener();
}

export function updateIncoming(item: Incoming, change: Partial<Incoming>) {
  if (drafts.get(item.target) === item) publish(item.target, { ...item, ...change });
}

export function decideTrust(item: Incoming) {
  const current = drafts.get(item.target);
  if (current?.id === item.id && current.trust === item.trust)
    updateIncoming(current, { trust: undefined, decided: true });
}

export function finishRetry(item: Incoming, result: Outcome<string>, source: SessionSource) {
  const current = drafts.get(item.target);
  if (current?.id !== item.id || !current.retrying || source.getClones().target !== item.target)
    return;
  if (!result.ok)
    return updateIncoming(current, { retrying: false, failure: result.failure.message });
  source.dismissClone(item.id);
  publish(item.target, {
    machine: item.machine,
    target: item.target,
    id: result.value,
    previousAttempt: { id: item.id, connection: source.getConnection() },
    name: item.name,
    since: source.getClones().revision,
    changed: Date.now(),
  });
}

export function resetIncoming() {
  drafts.clear();
}

export function useIncoming(source: SessionSource) {
  return useSyncExternalStore(subscribe, () => drafts.get(source.getClones().target));
}

export function showIncoming(item: Incoming) {
  chooseTarget(item.machine);
  const { target } = item;
  rememberFor(item.machine, {
    incoming: {
      target,
      reserved: () => !!drafts.get(target)?.waiting,
      leave: () => publish(target),
    },
    named: true,
    choice: undefined,
  });
  showView({ kind: "new" });
  closeOverlaysTo(() => composerOf(newSessionKey));
  focusComposer(newSessionKey);
}

export function writeDuringClone(source: SessionSource, id: string, name: string) {
  const { target, revision } = source.getClones();
  const current = drafts.get(target);
  if (current?.waiting) return showIncoming(current);
  const machine = source.machineId ?? machineOf(source.getConnection());
  const item = { machine, target, id, name, since: revision, changed: Date.now() };
  publish(target, item);
  showIncoming(item);
}

export function waitForClone(item: Incoming, pending: Waiting) {
  if (drafts.get(item.target) !== item || item.waiting || item.starting) return false;
  updateIncoming(item, { waiting: pending });
  return true;
}

function release(item: Incoming, project: string) {
  if (drafts.get(item.target) !== item) return;
  if (memoryFor(item.machine).incoming?.target === item.target)
    rememberFor(item.machine, { incoming: undefined, project, choice: undefined });
  publish(item.target);
}

async function start(item: Incoming, source: SessionSource, project: string, waiting: Waiting) {
  const { machine, target } = item;
  const draft = draftFor(newSessionKey, machine);
  const unchanged = () =>
    isCurrentDraft(machine, newSessionKey, draft) &&
    draft.revision === waiting.revision &&
    memoryFor(machine).incoming?.target === target &&
    (!!source.forMachine || memoryFor(machine).draft === waiting.text);
  if (!unchanged()) {
    release(item, project);
    draft.update({ failure: "The message changed. Check it and press Send again." });
    return;
  }
  const request = { ...waiting.request, project };
  const written = draft.read();
  const sending = { ...item, starting: true };
  publish(target, sending);
  const answer = await requestStart(source, request, written).catch(() => null);
  if (!answer) {
    if (unchanged())
      draft.update({
        failure: "Check the session list before sending again. The session may have started.",
      });
    release(sending, project);
    return;
  }
  const { outcome } = answer;
  if (outcome.outcome === "not-started") {
    if (unchanged()) draft.update({ failure: outcome.failure.message });
    release(sending, project);
    return;
  }
  const started = sortStarted(source, request, written, answer, outcome, keepTried);
  whenListed(
    source,
    started.id,
    (session) => {
      const mine = drafts.get(target) === sending && unchanged();
      const kept =
        !started.failure || giveToSession(started, request.text, written.chips, started.failure);
      if (mine && started.saved && kept) {
        draft.update({ text: "", chips: [], excerpts: [], failure: null });
        rememberFor(machine, { draft: "", prepared: {}, carried: {}, named: false });
      }
      release(sending, project);
      const view = currentView(getHistory());
      if (
        !mine ||
        !kept ||
        overlayOpen() ||
        newMachine() !== machine ||
        view.kind !== "new" ||
        view.automation
      )
        return;
      continueIn(started.id);
      openSession(source, session);
      focusComposer(started.id);
    },
    () => {
      if (unchanged()) draft.update({ failure: goneText });
      release(sending, project);
    },
  );
}

export function reconcileIncoming(source: SessionSource, item: Incoming, offersPlaces: boolean) {
  const snapshot = source.getClones();
  const connection = source.getConnection();
  if (
    drafts.get(item.target) !== item ||
    item.starting ||
    item.unknown ||
    item.retrying ||
    snapshot.target !== item.target ||
    !snapshot.current ||
    !ready(connection)
  )
    return;
  const job = snapshot.clones.find((one) => one.id === item.id);
  const previous = item.job;
  if (!job) {
    const retry = item.previousAttempt;
    if (
      !previous &&
      retry?.connection === connection &&
      snapshot.clones.some((one) => one.id === retry.id)
    )
      return;
    if (
      snapshot.revision > item.since &&
      (!previous || previous.state === "running" || previous.state === "done")
    )
      updateIncoming(item, { unknown: true, waiting: undefined, trust: undefined });
    return;
  }
  if (
    previous &&
    previous.state !== "running" &&
    (previous.state !== job.state || previous.project !== job.project)
  )
    return;
  if (job !== previous) {
    const moved =
      !previous ||
      job.phase !== previous.phase ||
      job.percent !== previous.percent ||
      job.received !== previous.received;
    updateIncoming(item, {
      job,
      name: job.name,
      ...(moved && { changed: Date.now() }),
      ...((job.state === "failed" || job.state === "cancelled") && { waiting: undefined }),
    });
    return;
  }
  if (
    job.state !== "done" ||
    item.trust ||
    !source
      .getState()
      ?.projects.some(
        (row) => row.id === job.project && (!source.forMachine || row.machine === item.machine),
      )
  )
    return;
  if (!item.decided) {
    if (item.checking === connection) return;
    updateIncoming(item, { checking: connection });
    void asksForTrust(source, job.project, offersPlaces).then((ask) => {
      const current = drafts.get(item.target);
      if (!current || current.id !== item.id || current.checking !== connection || current.unknown)
        return;
      if (!source.getClones().current || source.getConnection() !== connection)
        return updateIncoming(current, { checking: undefined });
      updateIncoming(current, ask ? { trust: job.project } : { decided: true });
    });
    return;
  }
  if (item.waiting) void start(item, source, job.project, item.waiting);
  else release(item, job.project);
}
