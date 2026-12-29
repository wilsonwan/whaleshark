import { RelocateFolder } from "../projects";
import { TriangleAlert } from "lucide-react";
import { createContext, useContext, useState, type ReactNode } from "react";
import { useMinuteClock } from "../sessions";
import { Button } from "../ui/Button";
import { cx } from "../ui/classes";
import { limitWords, usable } from "../usage";
import { DisclosureButton, useDisclosure } from "./Disclosure";
import { useSendAgain, type SendAgain } from "./send-again";

const unknownReason = "The agent stopped because of an error.";

/** What an agent said itself, closed until someone asks for it. */
export function ErrorDetails({ words }: { words: string }) {
  const { open, trigger, panel } = useDisclosure();
  return (
    <>
      <DisclosureButton
        {...trigger}
        className="-mx-1.5 flex min-h-7 w-fit items-center gap-1.5 rounded-row px-1.5 text-small text-muted"
      >
        Details
      </DisclosureButton>
      <p {...panel} className="text-small whitespace-pre-wrap text-muted wrap-anywhere">
        {open ? words : null}
      </p>
    </>
  );
}

function Actions({ again, waits }: { again: SendAgain; waits: boolean }) {
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const { goOn, scheduled } = again;
  async function press(act: () => Promise<string | null>) {
    setBusy(true);
    setFailure(await act());
    setBusy(false);
  }
  const offersGoOn = waits && goOn && !scheduled;
  return (
    <>
      <div className="flex flex-wrap justify-end gap-2">
        {goOn && scheduled && (
          <Button variant="quiet" disabled={busy} onClick={() => void press(() => goOn(false))}>
            Undo
          </Button>
        )}
        <Button
          variant={waits && goOn ? "default" : "primary"}
          disabled={busy || again.blocked}
          onClick={() => void press(again.send)}
        >
          Try again
        </Button>
        {offersGoOn && (
          <Button variant="primary" disabled={busy} onClick={() => void press(() => goOn(true))}>
            Go on then
          </Button>
        )}
      </div>
      {failure && (
        <p role="alert" className="text-small text-error wrap-anywhere">
          {failure}
        </p>
      )}
    </>
  );
}

function End({
  id,
  reason,
  error,
  waits = false,
}: {
  id: string;
  reason: ReactNode;
  error: string;
  waits?: boolean;
}) {
  const again = useSendAgain();
  const last = again?.end === id ? again : null;
  const details = error.trim() && error !== reason && `${error}.` !== reason;
  return (
    <div
      className={cx(
        "flex min-w-0 gap-2.5",
        last ? "rounded-card border border-line bg-fill px-4 py-3 text-ui" : "text-small",
      )}
    >
      <TriangleAlert
        aria-hidden
        className={cx("shrink-0 stroke-[1.75] text-error", last ? "mt-0.5 size-4" : "my-px size-4")}
      />
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <p className={cx("wrap-anywhere", !last && "text-muted")}>{reason}</p>
        {details && <ErrorDetails words={error} />}
        {last && !last.checkedFolder && !waits && <RelocateFolder project={last.project} />}
        {last && <Actions again={last} waits={waits} />}
      </div>
    </div>
  );
}

/** Why a turn failed, and the way to carry on while the conversation still ends there. */
export function FailedEnd({ id, error, why }: { id: string; error: string; why?: string }) {
  return <End id={id} reason={why ?? unknownReason} error={error} />;
}

export const DockedLimit = createContext<string | null>(null);

/** A turn that a usage limit stopped. */
export function LimitEnd({
  id,
  error,
  resetsAt,
}: {
  id: string;
  error: string;
  resetsAt: number | null;
}) {
  const now = useMinuteClock();
  const again = useSendAgain();
  const waits = usable(resetsAt) && resetsAt > now;
  const docked = useContext(DockedLimit) === id && (waits || !usable(resetsAt));
  const goesOn = again?.end === id && again.scheduled;
  const notice = waits
    ? "This session goes on by itself then."
    : "This session will go on by itself.";
  return (
    <End
      id={id}
      waits={waits}
      reason={
        docked
          ? goesOn
            ? notice
            : "Turn failed"
          : `${limitWords(resetsAt, now)}${goesOn ? ` ${notice}` : ""}`
      }
      error={error}
    />
  );
}
