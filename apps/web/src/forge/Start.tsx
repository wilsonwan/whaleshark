import type { Verify } from "./identity";
import { useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { draftFor, isCurrentDraft, newSessionKey } from "../composer/drafts";
import { showView } from "../history/history";
import { getMemory, memoryFor, selectTarget, remember } from "../new-session/memory";
import { useSource } from "../sessions/data";
import { Dialog } from "../ui/Dialog";
import { Button } from "../ui/Button";
import { useForge, useRead } from "./reads";

export function useProposal(verify?: Verify, head?: string) {
  const { view, current } = useForge();
  const source = useSource();
  const prepare = useRead(verify);
  const [problem, setProblem] = useState<string>();
  const [replace, showReplace] = useState<() => void>();
  const confirming = useRef(false);
  function setReplace(apply?: () => void) {
    confirming.current = !!apply;
    showReplace(() => apply);
  }
  const cancelPreparation = useEffectEvent(() => {
    prepare.cancel();
  });
  useLayoutEffect(() => {
    cancelPreparation();
    setProblem(undefined);
    setReplace(undefined);
  }, [head]);
  const { machine, project } = view;
  function start() {
    if (prepare.pending() || confirming.current || !current()) return;
    setProblem(undefined);
    const draft = draftFor(newSessionKey, machine);
    const initial = draft.read();
    const remembered = memoryFor(machine).draft;
    function blocked() {
      const state = draft.read();
      if (getMemory().starting || memoryFor(machine).starting)
        return "Wait for the outstanding session to start.";
      if (state.chips.length) return "Finish or remove attachments in New session first.";
      if (
        state.taking ||
        state.dictation?.kind === "listening" ||
        state.dictation?.kind === "transcribing"
      )
        return "Finish editing the message in New session first.";
      if (
        !isCurrentDraft(machine, newSessionKey, draft) ||
        initial !== state ||
        remembered !== memoryFor(machine).draft
      )
        return "The message in New session has changed. Try again.";
    }
    const reason = blocked();
    if (reason) return setProblem(reason);
    prepare.read(
      (forge) =>
        forge.startText({
          kind: view.tab === "issues" ? "issue" : "pullRequest",
          number: Number(view.item),
        }),
      ({ text: proposal }) => {
        const text = Array.from(proposal).slice(0, 16_384).join("");
        function apply() {
          if (!current()) return;
          setReplace(undefined);
          const reason = blocked();
          if (reason) return setProblem(reason);
          selectTarget(machine, project);
          draft.update({
            text,
            issue: view.tab === "issues" ? { project, number: Number(view.item) } : undefined,
            spans: [],
            copied: undefined,
            dictation: undefined,
            failure: null,
          });
          if (!source.forMachine) remember({ draft: text });
          showView({ kind: "new" });
        }
        const reason = blocked();
        if (reason) return setProblem(reason);
        if (draft.occupied || (!source.forMachine && remembered)) setReplace(apply);
        else apply();
      },
    );
  }
  return {
    start: prepare.busy || replace ? undefined : start,
    controls: (
      <>
        <Button variant="primary" disabled={prepare.busy || !!replace} onClick={start}>
          {prepare.busy ? "Preparing…" : "Start session"}
        </Button>
        {!prepare.busy && prepare.status}
        {problem && <p role="alert">{problem}</p>}
        {replace && (
          <Dialog
            open
            title="Replace the message you were writing in New session?"
            onOpenChange={(open) => {
              if (!open) setReplace(undefined);
            }}
            footer={
              <>
                <Button onClick={() => setReplace(undefined)}>Cancel</Button>
                <Button onClick={replace}>Replace</Button>
              </>
            }
          />
        )}
      </>
    ),
  };
}
