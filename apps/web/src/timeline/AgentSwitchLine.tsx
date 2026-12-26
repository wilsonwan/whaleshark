import { noHandover } from "@whaleshark/protocol";
import { useState } from "react";
import { nameLimit } from "../agent-line/choices";
import { Button } from "../ui/Button";
import { cut } from "../ui/cut";
import { Dialog, DialogClose } from "../ui/Dialog";
import { Revealed } from "../ui/Revealed";
import { ScrollArea } from "../ui/ScrollArea";
import type { AgentSwitch } from "./model";

function CopyHandover({ text }: { text: string }) {
  const [status, setStatus] = useState<"copied" | "failed">();
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setStatus("copied");
    } catch {
      setStatus("failed");
    }
  }
  return (
    <>
      {status === "failed" && (
        <span role="alert" className="text-error">
          Could not copy the handover.
        </span>
      )}
      {status === "copied" && <span role="status">Copied</span>}
      <Button onClick={() => void copy()}>Copy</Button>
    </>
  );
}

export function AgentSwitchLine({ item }: { item: AgentSwitch }) {
  const { from, to, leftOut, handover } = item;
  const anew = from.id === to.id;
  if (anew && handover === noHandover)
    return <div className="text-center text-small text-muted">Started the agent anew</div>;
  const same = !anew && cut(from.name, nameLimit) === cut(to.name, nameLimit);
  const label = (agent: typeof from) =>
    cut(agent.name, nameLimit) + (same ? " (" + agent.id + ")" : "");
  const next = label(to);
  return (
    <div className="text-center text-small text-muted">
      <Dialog
        size="large"
        showClose={false}
        trigger={
          <button
            type="button"
            aria-label={"Show handover for " + next}
            className="wrap-anywhere hover:underline"
          >
            {anew ? (
              "Started the agent anew with a summary"
            ) : (
              <>
                Switched from <Revealed controls text={label(from)} /> to{" "}
                <Revealed controls text={next} />
              </>
            )}
            {leftOut > 0 && `, ${leftOut} earlier entries left out of the handover`}
          </button>
        }
        title={
          <>
            Handover for <Revealed controls text={next} />
          </>
        }
        description="This record was prepared at the switch. Another switch can replace it before the next message."
        footer={
          <>
            <CopyHandover text={handover} />
            <DialogClose>
              <Button>Close</Button>
            </DialogClose>
          </>
        }
      >
        <ScrollArea aria-label="Handover text" className="max-h-[55dvh]">
          <pre className="font-code text-small wrap-anywhere whitespace-pre-wrap">{handover}</pre>
        </ScrollArea>
      </Dialog>
    </div>
  );
}
