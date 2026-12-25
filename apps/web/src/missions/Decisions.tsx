import type { MissionDecision } from "@whaleshark/protocol";
import { ChevronRight } from "lucide-react";
import { useEffect, useState } from "react";
import { counted } from "../links";
import { Button } from "../ui/Button";
import { cx } from "../ui/classes";
import { useCall } from "./act";
import { Failure, ItemRow } from "./rows";
import type { MissionDetail, Missions } from "../sessions";

export function Decisions({
  store,
  detail: { mission, decisions },
  disabled,
  onChange,
}: {
  store: Missions;
  detail: MissionDetail;
  disabled: boolean;
  /** Writes about a decision to the coordinator. */
  onChange: ((decision: MissionDecision) => void) | undefined;
}) {
  const { failure, busy, call } = useCall(store);
  const differing = decisions.filter(({ differs }) => differs);
  const small = decisions.filter(({ differs }) => !differs);
  const [open, setOpen] = useState(false);
  const newest = differing.reduce((at, decision) => Math.max(at, decision.at), 0);
  const { id, seenAt } = mission;
  const unseen = !disabled && newest > seenAt;
  useEffect(() => {
    if (unseen) store.call("missions.seen", { id, at: newest }).catch(() => {});
  }, [store, unseen, id, newest]);
  if (!decisions.length)
    return <p className="text-small text-muted">The coordinator has decided nothing yet.</p>;
  const row = (decision: MissionDecision) => (
    <ItemRow
      key={decision.id}
      title={decision.what}
      detail={
        <>
          {decision.instead && <span className="block">Instead of: {decision.instead}</span>}
          {decision.undo && <span className="block">To undo it: {decision.undo}</span>}
        </>
      }
    >
      {onChange && (
        <Button size="small" onClick={() => onChange(decision)}>
          Change
        </Button>
      )}
      {decision.differs && (
        <Button
          size="small"
          variant="quiet"
          disabled={disabled || busy}
          onClick={() => void call("missions.keepDecision", { id, decision: decision.id })}
        >
          Keep
        </Button>
      )}
    </ItemRow>
  );
  return (
    <div className="flex flex-col gap-4">
      <Failure>{failure}</Failure>
      {differing.length > 0 && (
        <section aria-label="You may see these differently" className="flex flex-col gap-2">
          <h3 className="text-small font-medium text-muted">You may see these differently</h3>
          <ul className="flex flex-col gap-3">{differing.map(row)}</ul>
        </section>
      )}
      {small.length > 0 && (
        <section aria-label="Small decisions" className="flex flex-col gap-2">
          <button
            type="button"
            aria-expanded={open}
            onClick={() => setOpen(!open)}
            className="-mx-1.5 flex min-h-7 w-fit items-center gap-2 rounded-row px-1.5 text-small text-muted hover:bg-hover hover:text-primary"
          >
            {counted(small.length, "small decision")}
            <ChevronRight
              aria-hidden
              className={cx("size-3.5 transition-[rotate]", open && "rotate-90")}
            />
          </button>
          {open && <ul className="flex flex-col gap-3">{small.map(row)}</ul>}
        </section>
      )}
    </div>
  );
}
