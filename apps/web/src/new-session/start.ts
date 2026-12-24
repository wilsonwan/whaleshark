import type { Attachment } from "@whaleshark/protocol";
import {
  linkIssue,
  mayHaveArrived,
  newKey,
  type SessionSource,
  type StartOutcome,
  type StartRequest,
  type Session,
  openSession,
} from "../sessions";
import {
  clearNewSessionAttachments,
  draftFor,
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
  if (machine !== old || project !== undefined) {
    abandonStart();
    const draft = draftFor(newSessionKey, old);
    draft.update({ failure: null });
  }
  selectTarget(machine, project);
}

/** Opens the page that asks an agent on `machine` for an automation. A message begun stays in the box. */
export function askForAutomation(machine: string) {
  selectTarget(machine);
  showView({ kind: "new", automation: true });
  focusComposer(newSessionKey, "end");
}

/** What the agent is sent for what the person wants to run automatically. */
export const automationRequest = (text: string) =>
  text ? "Make an automation: " + text : "Make an automation.";

let attempt = 0;
let stopWaiting = () => {};

function whenListed(
  source: SessionSource,
  id: string,
  listed: (session: Session) => void,
  gone: () => void,
): () => void {
  const find = () => source.getState()?.sessions.find((session) => session.id === id);
  const now = find();
  if (now) {
    listed(now);
    return () => {};
  }
  const stop = source.subscribe((change) => {
    if (change.removedSessions.includes(id)) {
      stop();
      gone();
      return;
    }
    const session = find();
    if (!session) return;
    stop();
    listed(session);
  });
  return stop;
}

/**
  Gives up the start on its way, if any: its answer is ignored, the wait for its session ends,
  and the view can send again with its text.
*/
export function abandonStart() {
  attempt++;
  stopWaiting();
  stopWaiting = () => {};
  if (getMemory().starting) remember({ starting: false });
}

type KeepTried = (
  place: { machine: string; session: string },
  message: { key: string; at: number; text: string; files: Attachment[]; project: string },
  source: SessionSource,
) => void;

/**
  Starts a session from the New session view. Null when a start is already on its way. The view
  stays starting, with its text, until the source lists the new session, which is then opened
  if the New session view is still shown. A session the source removes before listing it ends
  the start with the text kept and `goneText` on the failure line. A first message whose answer got
  lost goes to `keepTried`.
*/
export async function startNewSession(
  source: SessionSource,
  request: StartRequest,
  keepTried: KeepTried,
): Promise<StartOutcome | null> {
  if (getMemory().starting) return null;
  const mine = ++attempt;
  const connection = source.getConnection();
  const machine = machineOf(connection);
  const draft = draftFor(newSessionKey, machine);
  const { issue, from } = draft.read();
  const files = readyFiles(draft.read().chips);
  const key = newKey();
  const at = Date.now();
  remember({ starting: true, creating: !!request.worktree });
  let outcome: StartOutcome;
  try {
    outcome = await source.startSession(
      from?.project === request.project
        ? { ...request, key, from: { kind: from.kind, number: from.number } }
        : { ...request, key },
    );
  } catch (error) {
    if (mine === attempt) remember({ starting: false });
    throw error;
  }
  if (mine !== attempt) return null;
  if (request.worktree && connection !== source.getConnection()) {
    remember({ starting: false });
    draft.update({
      failure: "The connection changed. Check the session list before starting again.",
    });
    return outcome;
  }
  if (outcome.outcome === "not-started") {
    remember({ starting: false });
    draft.update({ failure: outcome.failure.message });
    return outcome;
  }
  const refused = outcome.outcome === "not-sent" ? outcome.failure : null;
  const lost = refused !== null && mayHaveArrived(refused);
  const failure = lost ? null : refused;
  if (lost) {
    const place = { machine, session: outcome.session };
    keepTried(place, { key, at, text: request.text, files, project: request.project }, source);
  }
  if (failure !== null) draft.update({ failure: failure.message, chips: uploaded(files, failure) });
  const id = outcome.session;
  if (issue?.project === request.project) linkIssue(request.project, id, issue.number);
  stopWaiting = whenListed(
    source,
    id,
    (session) => {
      stopWaiting = () => {};
      if (outcome.copied && (outcome.copied.skippedCount > 0 || outcome.copied.limit !== null)) {
        draftFor(id, machine).update({ copied: outcome.copied });
      }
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
      if (source.forMachine) draft.update({ chips: [], text: "", failure: null });
      else clearNewSessionAttachments();
      remember({ starting: false, draft: "", choice: undefined, carried: {}, prepared: {} });
      if (currentView(getHistory()).kind !== "new") return;
      if (failure === null) continueIn(id);
      openSession(source, session);
      focusComposer(id);
    },
    () => {
      abandonStart();
      draft.update({ failure: goneText });
    },
  );
  return outcome;
}
