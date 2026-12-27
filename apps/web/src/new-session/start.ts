import type { Attachment } from "@whaleshark/protocol";
import {
  linkIssue,
  mayHaveArrived,
  newKey,
  type SessionSource,
  type StartOutcome,
  type StartRequest,
  openSession,
  whenListed,
} from "../sessions";
import {
  clearNewSessionAttachments,
  type Draft,
  draftFor,
  isCurrentDraft,
  machineOf,
  readyFiles,
  uploaded,
} from "../composer/drafts";
import { focusComposer } from "../composer/focus";
import { continueIn } from "../conversation";
import { currentView, getHistory, showView } from "../history/history";
import { getMemory, newMachine, selectTarget, newSessionKey, remember } from "./memory";

export const goneText = "The new session is no longer on the server";

export function chooseTarget(machine: string, project?: string) {
  const old = newMachine();
  if (machine !== old || (project !== undefined && project !== getMemory().project)) abandonStart();
  selectTarget(machine, project);
}

/** Opens the page that asks an agent on `machine` for an automation. A message begun stays in the box. */
export function askForAutomation(machine: string) {
  chooseTarget(machine);
  showView({ kind: "new", automation: true });
  focusComposer(newSessionKey, "end");
}

/** What the agent is sent for what the person wants to run automatically. */
export const automationRequest = (text: string) =>
  text ? "Make an automation: " + text : "Make an automation.";

const pending = new WeakSet<object>();

export function pendingStart(draft: Draft) {
  return pending.has(draft.revision);
}

let attempt = 0;
let stopWaiting = () => {};

/**
  Stops waiting for the session and leaves the view free to send again. A confirmed send
  still clears the original draft if it has not changed.
*/
export function abandonStart() {
  attempt++;
  stopWaiting();
  stopWaiting = () => {};
  if (getMemory().starting) remember({ starting: false });
}

type KeepTried = (
  place: { machine: string; session: string },
  message: {
    key: string;
    at: number;
    text: string;
    files: Attachment[];
    project: string;
    agent: string;
    attempt: "keyed" | { seq: number; queue: string[] };
  },
  source: SessionSource,
) => boolean;

/**
  Starts a session from the New session view. Null when a start is already on its way. The view
  stays starting, with its text, until the source lists the new session, which is then opened
  if the New session view is still shown. A session the source removes before listing it ends
  the start with the text kept and `goneText` on the failure line. A first message whose answer got
  lost goes to `keepTried`. `writtenOn` is the connection that has the text, when that is another.
*/
export async function startNewSession(
  source: SessionSource,
  request: StartRequest,
  keepTried: KeepTried,
  writtenOn?: string,
): Promise<StartOutcome | null> {
  if (getMemory().starting) return null;
  const connection = source.getConnection();
  const machine = machineOf(connection);
  const origin = writtenOn ?? machine;
  const draft = draftFor(newSessionKey, origin);
  const original = draft.revision;
  if (pending.has(original)) return null;
  const mine = ++attempt;
  const { issue, from, chips } = draft.read();
  const files = readyFiles(chips);
  const key = newKey();
  const at = Date.now();
  pending.add(original);
  remember({ starting: true, creating: !!request.worktree });
  let outcome: StartOutcome;
  try {
    outcome = await source.startSession(
      from?.project === request.project
        ? {
            ...request,
            key,
            from: {
              kind: from.kind,
              number: from.number,
              ...(from.source && { source: from.source }),
            },
          }
        : { ...request, key },
    );
  } catch (error) {
    if (mine === attempt) remember({ starting: false });
    throw error;
  } finally {
    pending.delete(original);
    if (mine !== attempt && newMachine() === origin && draft.revision === original) remember({});
  }
  if (mine === attempt && request.worktree && connection !== source.getConnection()) {
    remember({ starting: false });
    draft.update({
      failure: "The connection changed. Check the session list before starting again.",
    });
    return outcome;
  }
  if (outcome.outcome === "not-started") {
    if (mine !== attempt) return null;
    remember({ starting: false });
    draft.update({ failure: outcome.failure.message });
    return outcome;
  }
  const refused = outcome.outcome === "not-sent" ? outcome.failure : null;
  const lost = refused !== null && mayHaveArrived(refused);
  const failure = lost ? null : refused;
  let saved = true;
  if (lost && outcome.outcome === "not-sent") {
    const place = { machine, session: outcome.session };
    saved = keepTried(
      place,
      {
        key,
        at,
        text: request.text,
        files,
        project: request.project,
        agent: request.agent,
        attempt: outcome.keyed ? "keyed" : { seq: 0, queue: [] },
      },
      source,
    );
  }
  const id = outcome.session;
  if (!saved)
    draftFor(id, machine).update({
      failure:
        "Could not save the retry. Your first message is still in New session. Check the conversation before sending again.",
    });
  if (issue?.project === request.project) linkIssue(request.project, id, issue.number);
  if (outcome.copied && (outcome.copied.skippedCount > 0 || outcome.copied.limit !== null))
    draftFor(id, machine).update({ copied: outcome.copied });

  let revision = original;
  const unchanged = () =>
    isCurrentDraft(origin, newSessionKey, draft) && draft.revision === revision;
  const clearOriginal = () => {
    if (!saved || !unchanged()) return;
    if (source.forMachine) draft.update({ chips: [], excerpts: [], text: "", failure: null });
    else if (draft.read().excerpts.length) draft.update({ excerpts: [] });
  };
  if (failure && unchanged()) {
    draft.update({ failure: failure.message, chips: uploaded(files, failure, chips) });
    revision = draft.revision;
  }
  if (mine !== attempt) {
    if (!failure) clearOriginal();
    return null;
  }
  const stop = whenListed(
    source,
    id,
    (session) => {
      stopWaiting = () => {};
      if (failure !== null) {
        const destination = draftFor(id, machine);
        if (destination.occupied) {
          remember({ starting: false });
          destination.update({
            failure: failure.message + " Your first message is still in New session.",
          });
          return;
        }
        destination.update({
          text: request.text,
          chips: draft.read().chips,
          failure: failure.message,
        });
      }
      clearOriginal();
      if (saved && !source.forMachine) clearNewSessionAttachments();
      remember({
        starting: false,
        named: false,
        ...(saved && { draft: "" }),
        choice: undefined,
        carried: {},
        prepared: {},
      });
      if (currentView(getHistory()).kind !== "new") return;
      if (failure === null) continueIn(id);
      openSession(source, session);
      focusComposer(id);
    },
    () => {
      stopWaiting = () => {};
      remember({ starting: false });
      draft.update({ failure: goneText });
    },
  );
  if (getMemory().starting)
    stopWaiting = () => {
      stop();
      if (failure && unchanged() && revision !== original) draft.update({ failure: null });
      if (!failure) clearOriginal();
    };
  return outcome;
}
