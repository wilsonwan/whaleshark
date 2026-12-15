import type { ReactNode } from "react";
import { useMachineInSentence } from "../machines/sentence";
import { cx } from "../ui/classes";
import { Revealed } from "../ui/Revealed";

function Caption({ inset, children }: { inset?: boolean; children: ReactNode }) {
  return (
    <p className={cx("text-small text-muted wrap-anywhere", inset ? "px-3.5 py-1.5" : "px-1")}>
      {children}
    </p>
  );
}

/** Names the machine whose settings are beside it. `inset` fits it inside a settings group. */
export function MachineCaption({ inset }: { inset?: boolean }) {
  const machine = useMachineInSentence();
  return (
    <Caption inset={inset}>
      Applies to <Revealed text={machine ?? "the machine you connect to"} />.
    </Caption>
  );
}

/** Marks settings that the app keeps itself. It goes inside a settings group. */
export function AppCaption() {
  return <Caption inset>Applies to this app, on every machine.</Caption>;
}
