import type { Params, Result } from "@whaleshark/protocol";
import { useState } from "react";
import { sessionDraft } from "../composer/drafts";
import { focusComposer } from "../composer/focus";
import { showSession, type SessionSource } from "../sessions";
import type { MissionMethod, Missions } from "../sessions";

/** Calls the server and keeps what went wrong last, to show it where the button is. */
export function useCall(store: Missions | undefined) {
  const [state, setState] = useState({ busy: false, failure: "" });
  async function call<M extends MissionMethod>(
    method: M,
    params: Params<M>,
  ): Promise<Result<M> | undefined> {
    if (!store) return undefined;
    setState({ busy: true, failure: "" });
    try {
      const result = await store.call(method, params);
      setState({ busy: false, failure: "" });
      return result;
    } catch (problem) {
      setState({
        busy: false,
        failure: problem instanceof Error ? problem.message : "That did not work.",
      });
      return undefined;
    }
  }
  return { ...state, call };
}

/** Puts the start of a message in the chat with the coordinator, for the person to finish. */
export function beginMessage(source: SessionSource, session: string, text: string) {
  const draft = sessionDraft(source, session);
  const { text: before } = draft.read();
  draft.update({ text: before.trim() ? `${before.trimEnd()}\n\n${text}` : text });
  requestAnimationFrame(() => focusComposer(session, "end"));
}

/** Shows a session, also one that is archived and was not read yet. */
export function openById(source: SessionSource, id: string, show = showSession) {
  const listed = () => !!source.getState()?.sessions.some((session) => session.id === id);
  if (listed()) return show(source, id);
  const release = source.showReference(id, () =>
    queueMicrotask(() => {
      if (listed()) show(source, id);
      release();
    }),
  );
}
