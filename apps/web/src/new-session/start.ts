import { showFailure } from "../composer/failures";
import { setDraft } from "../composer/drafts";
import { focusComposer } from "../composer/focus";
import { currentView, getHistory } from "../history/history";
import type { SessionSource, StartOutcome, StartRequest } from "../sessions/data";
import { openSession } from "../sessions/open";
import { newSessionKey, remember } from "./memory";

function whenListed(source: SessionSource, id: string, then: () => void) {
  const listed = () => source.getState()?.sessions.some((session) => session.id === id) ?? false;
  if (listed()) return then();
  const stop = source.subscribe(() => {
    if (!listed()) return;
    stop();
    then();
  });
}

export async function startNewSession(
  source: SessionSource,
  request: StartRequest,
): Promise<StartOutcome> {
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
