import { Button as BaseButton } from "@base-ui/react/button";
import { useRef, useState } from "react";
import { useCapabilities } from "../new-session/agents";
import { useSource } from "../sessions/data";
import type { Session } from "../sessions/model";
import { Button } from "../ui/Button";
import { count } from "../ui/count";
import { cut } from "../ui/cut";
import { Popover } from "../ui/Popover";
import { Revealed } from "../ui/Revealed";
import { descriptionLimit } from "./choices";
import { canCompact } from "./compact";
import { contextLevel, contextPercent, ringShare, type ContextLevel } from "./context";

const arcColours: Record<ContextLevel, string> = {
  normal: "stroke-accent",
  warning: "stroke-appr-badge-fg",
  danger: "stroke-error",
};

function Ring({ share, level }: { share: number; level: ContextLevel }) {
  return (
    <svg aria-hidden viewBox="0 0 20 20" className="size-5 fill-none">
      <circle cx="10" cy="10" r="8" strokeWidth="2.5" className="stroke-line-strong" />
      {share > 0 ? (
        <circle
          data-arc
          data-level={level}
          cx="10"
          cy="10"
          r="8"
          strokeWidth="2.5"
          strokeLinecap="round"
          pathLength="100"
          strokeDasharray={`${share * 100} 100`}
          transform="rotate(-90 10 10)"
          className={arcColours[level]}
        />
      ) : null}
    </svg>
  );
}

/**
  The context meter at the right end of the agent line: a ring that shows how full the agent's
  context is, which opens to the figures and a Compact button. Shown when the agent offers it.
*/
export function ContextMeter({ session }: { session: Session }) {
  const source = useSource();
  const capabilities = useCapabilities(source, session.agent);
  const [open, setOpen] = useState(false);
  const [compacting, setCompacting] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const started = useRef(false);
  if (!capabilities.contextUsage) return null;

  const { context } = session;
  const percent = contextPercent(context);
  const level = percent === null ? "normal" : contextLevel(percent);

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
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        setFailure(null);
      }}
      trigger={
        <BaseButton
          aria-label={percent === null ? "Context: not known yet" : `Context: ${percent}% used`}
          className="ml-auto flex size-7 shrink-0 items-center justify-center rounded-full text-muted transition-colors hover:bg-hover data-popup-open:bg-hover"
        >
          <Ring share={ringShare(context)} level={level} />
        </BaseButton>
      }
    >
      <p className="text-ui">
        {percent === null
          ? "Shown after the agent's first reply"
          : `${percent}% of the context used`}
      </p>
      {context ? (
        <p className="text-small text-muted">
          {count(context.used)} of {count(context.limit)} tokens
        </p>
      ) : null}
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
