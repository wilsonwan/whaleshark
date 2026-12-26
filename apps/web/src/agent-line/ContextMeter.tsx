import { useRef, useState } from "react";
import { useCapabilities } from "../new-session/agents";
import { useSource, type Session } from "../sessions";
import { Button } from "../ui/Button";
import { count } from "../ui/count";
import { cut } from "../ui/cut";
import { MeterButton } from "../ui/Meter";
import { Popover } from "../ui/Popover";
import { Revealed } from "../ui/Revealed";
import { descriptionLimit } from "./choices";
import { canCompact } from "./compact";
import { contextLevel, contextPercent, ringShare } from "./context";

/** How full the context is. Press it for the figures and to compact. */
export function ContextMeter({ session }: { session: Session }) {
  const source = useSource();
  const capabilities = useCapabilities(source, session.agent);
  const [open, setOpen] = useState(false);
  const [compacting, setCompacting] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const started = useRef(false);
  const { context } = session;
  const percent = contextPercent(context);
  if (!capabilities.contextUsage || context === null || percent === null) return null;

  const compact = () => {
    if (started.current) return;
    started.current = true;
    setCompacting(true);
    setFailure(null);
    void source.compact(session.id).then((outcome) => {
      started.current = false;
      setCompacting(false);
      if (outcome.ok) setOpen(false);
      else setFailure(outcome.failure.message);
    });
  };

  return (
    <Popover
      label="Context"
      side="bottom"
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        setFailure(null);
      }}
      trigger={
        <MeterButton
          aria-label={`Context: ${percent}% used`}
          name="Context"
          share={ringShare(context)}
          tone={contextLevel(context)}
          figure={`${percent}% used`}
        />
      }
    >
      <p className="text-ui">{percent}% of the context used</p>
      <p className="text-small text-muted">
        {count(context.used)} of {count(context.limit)} tokens
      </p>
      {capabilities.compact ? (
        <>
          <Button onClick={compact} disabled={compacting || !canCompact(session, capabilities)}>
            Compact
          </Button>
          <p className="text-small text-muted">
            Compacting summarises the conversation to free context.
          </p>
        </>
      ) : null}
      {failure ? (
        <p role="alert" className="text-small text-error wrap-anywhere">
          <Revealed text={cut(failure, descriptionLimit)} />
        </p>
      ) : null}
    </Popover>
  );
}
