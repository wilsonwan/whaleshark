import { showFailure } from "../composer/failures";
import { setDraft } from "../composer/drafts";
import { focusComposer } from "../composer/focus";
import { currentView, getHistory } from "../history/history";
import type { SessionSource, StartOutcome, StartRequest } from "../sessions/data";
import { openSession } from "../sessions/open";
import { getMemory, newSessionKey, remember } from "./memory";

/** Calls `then` once the source lists the session, at once when it already does. */
function whenListed(source: SessionSource, id: string, then: () => void) {
  const listed = () => source.getState()?.sessions.some((session) => session.id === id) ?? false;
  if (listed()) return then();
  const stop = source.subscribe(() => {
    if (!listed()) return;
    stop();
    then();
  });
}

/**
  Starts a session from the New session view and says how it ended, or undefined when a start is
  already on its way. The new session is shown, with its composer focused, once the source lists
  it, and only while the New session view is still the one shown.
*/
export async function startNewSession(
  source: SessionSource,
  request: StartRequest,
): Promise<StartOutcome | undefined> {
  if (getMemory().starting) return undefined;
  remember({ starting: true });
  let outcome: StartOutcome;
  try {
    outcome = await source.startSession(request);
  } finally {
    remember({ starting: false });
  }
  if (outcome.outcome === "not-started") {
    showFailure(newSessionKey, outcome.failure.message);
    return outcome;
  }
  remember({ draft: "" });
  const { session: id } = outcome;
  whenListed(source, id, () => {
    if (outcome.outcome === "not-sent") {
      setDraft(id, request.text);
      showFailure(id, outcome.failure.message);
    }
    const session = source.getState()?.sessions.find((entry) => entry.id === id);
    if (!session || currentView(getHistory()).kind !== "new") return;
    openSession(source, session);
    focusComposer(id);
  });
  return outcome;
}
