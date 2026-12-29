import { useState } from "react";
import type { Result } from "@whaleshark/protocol";
import { inSentence } from "../machines";
import { namesText } from "../other-computers";
import { Button } from "../ui/Button";
import { Dialog, DialogClose } from "../ui/Dialog";
import type { ComputerPhones } from "./context";

type Target = Pick<ComputerPhones, "id" | "name" | "serverId" | "destinationVersion" | "address">;
const targetOf = ({ id, name, serverId, destinationVersion, address }: Target): Target => ({
  id,
  name,
  serverId,
  destinationVersion,
  address,
});
type Progress = Target &
  (
    | { state: "working" }
    | { state: "changed" }
    | { state: "failed"; message: string }
    | { state: "done"; result: Result<"phones.signOutOthers">; byHand: boolean }
  );

async function signOut(target: Target, computer?: ComputerPhones): Promise<Progress> {
  if (
    !computer ||
    computer.destinationVersion !== target.destinationVersion ||
    computer.address !== target.address ||
    (target.serverId && target.serverId !== computer.serverId)
  )
    return { ...target, state: "changed" };
  if (!computer.connected)
    return { ...target, state: "failed", message: "Offline. Connect to this computer first." };
  const read = computer.read;
  if (!read) return { ...target, state: "failed", message: "The connection is not ready." };
  const byHand = read.status.status === "available" && read.status.byHand.length > 0;
  const reply = await read.source.signOutOthers();
  return reply.ok
    ? { ...target, state: "done", result: reply.value, byHand }
    : { ...target, state: "failed", message: reply.failure.message };
}

function OutcomeText({ progress }: { progress: Progress }) {
  if (progress.state === "working") return <>Signing out…</>;
  if (progress.state === "changed")
    return (
      <span className="text-error">
        Access may remain. The saved connection changed. Choose {action} again to confirm.
      </span>
    );
  if (progress.state === "failed")
    return <span className="text-error">Access may remain. {progress.message}</span>;
  const { removed, keyElsewhere, keptByHub } = progress.result;
  return (
    <>
      {removed === 1 ? "Removed 1 pairing." : `Removed ${removed} pairings.`} Pairing codes expired.
      {keyElsewhere || progress.byHand ? (
        <span className="block">
          {keyElsewhere
            ? "A removed key also has access by hand."
            : "Access added by hand remains."}{" "}
          Manage it separately in{" "}
          <code className="font-code text-code">~/.ssh/authorized_keys</code>.
        </span>
      ) : null}
      {keptByHub > 0 ? (
        <span className="block">
          The hub still grants access to {keptByHub === 1 ? "1 device" : `${keptByHub} devices`}.{" "}
          Use Remove everywhere in Devices of the hub.
        </span>
      ) : null}
    </>
  );
}

const action = "Sign out other devices";

export function useSignOutOthers(computers: readonly ComputerPhones[]) {
  const [asking, setAsking] = useState<Target[]>();
  const [progress, setProgress] = useState<Progress[]>([]);
  const busy = progress.some((item) => item.state === "working");
  const failed = progress.filter((item) => item.state === "failed");
  const run = (targets: Target[], retry = false) => {
    if (busy) return;
    setAsking(undefined);
    const working = (target: Target): Progress => ({ ...targetOf(target), state: "working" });
    setProgress(
      retry
        ? progress.map((item) => (item.state === "failed" ? working(item) : item))
        : targets.map(working),
    );
    for (const target of targets) {
      const computer = computers.find((item) => item.id === target.id);
      void signOut(targetOf(target), computer).then((outcome) => {
        setProgress((before) => before.map((item) => (item.id === target.id ? outcome : item)));
      });
    }
  };
  return {
    button: (
      <Dialog
        trigger={
          <Button variant="danger" disabled={busy}>
            {action}
          </Button>
        }
        open={!!asking}
        onOpenChange={(open) => setAsking(open ? computers.map(targetOf) : undefined)}
        title={`${action}?`}
        description={`This applies to ${namesText((asking ?? []).map(({ name }) => inSentence(name)))}.`}
        footer={
          <>
            <DialogClose>
              <Button>Cancel</Button>
            </DialogClose>
            <Button
              variant="danger"
              disabled={!asking || busy}
              onClick={() => asking && run(asking)}
            >
              {action}
            </Button>
          </>
        }
      >
        <p>
          This connection stays open. Other directly paired devices will disconnect and need to pair
          again. Outstanding pairing codes will stop working.
        </p>
        <p>
          Access added by hand or granted through a hub may remain. Offline computers need a
          separate retry.
        </p>
      </Dialog>
    ),
    report: progress.length ? (
      <div className="flex flex-col items-start gap-2 px-3.5 py-2 text-small">
        <ul
          aria-label="Sign-out results"
          aria-live="polite"
          className="flex flex-col gap-2 wrap-anywhere"
        >
          {progress.map((item) => (
            <li key={item.id}>
              <span className="font-semibold">{item.name}</span> · <OutcomeText progress={item} />
            </li>
          ))}
        </ul>
        {failed.length ? (
          <Button size="small" variant="danger" disabled={busy} onClick={() => run(failed, true)}>
            Try again
          </Button>
        ) : null}
      </div>
    ) : null,
  };
}
