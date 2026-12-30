import { useEffect, useState } from "react";
import type { ServerState } from "../desktop";
import { CopyLine } from "../help";
import { useMachinesStore } from "../machines";
import { PairAgain } from "../other-computers";

const makeKey = "ssh-keygen -t ed25519";

/** What to run so that a computer that takes keys only lets this one in. */
export function KeyHelp({ state, name }: { state: ServerState; name: string }) {
  const desktop = useMachinesStore()?.desktop;
  const [command, setCommand] = useState<string | null>();
  const { machine } = state;
  useEffect(() => {
    if (!desktop?.keyCommand || machine === null) return;
    let current = true;
    void desktop.keyCommand(machine).then((next) => {
      if (current) setCommand(next);
    });
    return () => {
      current = false;
    };
  }, [desktop, machine, state]);
  const ended = state.state === "needs-person" && state.pairingEnded;
  return (
    <div className="flex flex-col gap-1.5 text-small">
      {machine ? <PairAgain machine={machine} /> : null}
      {ended ? (
        <p className="text-muted">
          If you use a hub, ask someone on another device to let this computer in again.
        </p>
      ) : null}
      {command !== undefined ? (
        <>
          <p className="text-muted">
            {command === null
              ? "This computer has no key yet. Make one with this line in a terminal here, then try again."
              : ended
                ? `To add access by hand, run this in a terminal on ${name}, then try again.`
                : `Run this in a terminal on ${name}, then try again.`}
          </p>
          <CopyLine text={command ?? makeKey} />
        </>
      ) : null}
    </div>
  );
}
