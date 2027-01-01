import type { Attachment } from "@whaleshark/protocol";
import {
  actionState,
  archivedFolderText,
  type Failure,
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
  type Chip,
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

const automationStart = "Make an automation: ";
const emptyAutomation = "Make an automation.";

/** What the agent is sent for what the person wants to run automatically. */
export const automationRequest = (text: string) =>
  text ? automationStart + text : emptyAutomation;

/** What the person wrote for what the agent is sent. */
export function automationWords(request: string) {
  if (request === emptyAutomation) return "";
  return request.startsWith(automationStart) ? request.slice(automationStart.length) : request;
}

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

export type KeepTried = (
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

type FirstMessage = Pick<ReturnType<Draft["read"]>, "issue" | "from" | "chips">;

export interface StartAnswer {
  key: string;
  at: number;
  machine: string;
  outcome: StartOutcome;
}

export function archivedDestination(
  source: SessionSource,
  project: string,
  connection = source.getConnection(),
) {
  const state = actionState(source, connection) ?? source.getState();
  return state?.projects.some((row) => row.id === project && row.archived);
}

/** Asks for a session under a new key, with the forge item that the message belongs to. */
export async function requestStart(
  source: SessionSource,
  request: StartRequest,
  { from }: Pick<FirstMessage, "from">,
): Promise<StartAnswer> {
  const key = newKey();
  const at = Date.now();
  const connection = source.getConnection();
  const machine = machineOf(connection);
  if (archivedDestination(source, request.project, connection))
    return {
      key,
      at,
      machine,
      outcome: { outcome: "not-started", failure: { message: archivedFolderText } },
    };
  const outcome = await source.startSession(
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
  return { key, at, machine, outcome };
}

/**
  Sorts what became of the first message of a session that exists. `failure` says why it was
  refused. One whose answer got lost goes to `keepTried`, and `saved` is false where that could not
  keep it.
*/
export function sortStarted(
  source: SessionSource,
  request: StartRequest,
  { issue, chips }: Pick<FirstMessage, "issue" | "chips">,
  { key, at, machine }: StartAnswer,
  outcome: Exclude<StartOutcome, { outcome: "not-started" }>,
  keepTried: KeepTried,
) {
  const id = outcome.session;
  const refused = outcome.outcome === "not-sent" ? outcome.failure : null;
  const lost = !request.secrets && refused !== null && mayHaveArrived(refused);
  const saved =
    !lost ||
    keepTried(
      { machine, session: id },
      {
        key,
        at,
        text: request.text,
        files: readyFiles(chips),
        project: request.project,
        agent: request.agent,
        attempt: "keyed" in outcome && outcome.keyed ? "keyed" : { seq: 0, queue: [] },
      },
      source,
    );
  if (!saved)
    draftFor(id, machine).update({
      failure:
        "Could not save the retry. Your first message is still in New session. Check the conversation before sending again.",
    });
  if (issue?.project === request.project) linkIssue(request.project, id, issue.number);
  if (outcome.copied && (outcome.copied.skippedCount > 0 || outcome.copied.limit !== null))
    draftFor(id, machine).update({ copied: outcome.copied });
  return { id, machine, lost, saved, failure: lost ? null : refused };
}

/** Puts a refused first message into the box of its session. False where that box is taken. */
export function giveToSession(
  { id, machine }: { id: string; machine: string },
  text: string,
  chips: readonly Chip[],
  failure: Failure,
) {
  const destination = draftFor(id, machine);
  if (destination.occupied) {
    destination.update({
      failure: failure.message + " Your first message is still in New session.",
    });
    return false;
  }
  destination.update({ text, chips, failure: failure.message });
  return true;
}

/** The same request without fetching, where only that failed. */
export function withoutFetching(
  request: StartRequest,
  { code }: Failure,
): StartRequest | undefined {
  const { worktree } = request;
  return code === "fetch_failed" &&
    worktree?.base.kind === "remote" &&
    worktree.base.fetch !== false
    ? { ...request, worktree: { ...worktree, base: { ...worktree.base, fetch: false } } }
    : undefined;
}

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
  const origin = writtenOn ?? machineOf(connection);
  const draft = draftFor(newSessionKey, origin);
  const original = draft.revision;
  if (pending.has(original)) return null;
  const mine = ++attempt;
  const written = draft.read();
  const { chips } = written;
  pending.add(original);
  remember({ starting: true, creating: !!request.worktree });
  let answer: StartAnswer;
  try {
    answer = await requestStart(source, request, written);
  } catch (error) {
    if (mine === attempt) remember({ starting: false });
    throw error;
  } finally {
    pending.delete(original);
    if (mine !== attempt && newMachine() === origin && draft.revision === original) remember({});
  }
  const { outcome } = answer;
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
  const started = sortStarted(source, request, written, answer, outcome, keepTried);
  const { id, saved, failure } = started;

  let revision = original;
  const unchanged = () =>
    isCurrentDraft(origin, newSessionKey, draft) && draft.revision === revision;
  const clearOriginal = () => {
    if (!saved || !unchanged()) return;
    if (source.forMachine) draft.update({ chips: [], excerpts: [], text: "", failure: null });
    else if (draft.read().excerpts.length) draft.update({ excerpts: [] });
  };
  if (failure && unchanged()) {
    draft.update({
      failure: failure.message,
      chips: uploaded(readyFiles(chips), failure, chips),
    });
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
      if (failure && !giveToSession(started, request.text, draft.read().chips, failure)) {
        remember({ starting: false });
        return;
      }
      if (request.secrets) {
        if (failure) {
          const target = draftFor(id, started.machine).secrets;
          target.values = request.secrets;
          target.retry = { key: answer.key, text: request.text };
        }
        draft.secrets.values = [];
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
      continueIn(id);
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
