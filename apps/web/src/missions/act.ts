import type { Params, Result } from "@whaleshark/protocol";
import { useState } from "react";
import { focusComposer, sessionDraft } from "../composer";
import type { MissionMethod, Missions, SessionSource } from "../sessions";

export { openById } from "../sessions";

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
