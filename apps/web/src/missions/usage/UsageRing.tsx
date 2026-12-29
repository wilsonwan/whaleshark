import { useRef, useState } from "react";
import { contextPercent } from "../../agent-line/context";
import { useKnownAgent } from "../../new-session/agents";
import { openThread, useMinuteClock, useSource, type Session } from "../../sessions";
import { Button } from "../../ui/Button";
import { count } from "../../ui/count";
import { IconButton } from "../../ui/IconButton";
import { Popover } from "../../ui/Popover";
import { ChooseLimits, showLimits } from "../../usage/LimitMeter";
import { useSessionLimits } from "../../usage/tightest";
import { openProjectSettings } from "../settings/open";
import {
  isArchivedProject,
  isPausedProject,
  type ThreadDesk,
  useOnStore,
  useThreadDesk,
} from "../thread-desk";
import { ringFill } from "./ring-fill";
import { RingThreads } from "./RingThreads";
import { UsedLimits } from "./UsedLimits";

export function UsageRing({ session }: { session: Session }) {
  const desk = useThreadDesk(session.machine, session.mission?.id);
  const locked = useOnStore(
    desk,
    (project) => isPausedProject(project) || isArchivedProject(project),
  );
  return desk && !locked ? <Ring desk={desk} session={session} /> : null;
}

function Ring({ desk, session }: { desk: ThreadDesk; session: Session }) {
  const trigger = useRef<HTMLButtonElement>(null);
  const leaving = useRef(false);
  const [open, setOpen] = useState(false);
  const part = session.mission?.part;
  const hasUsage = useOnStore(desk, ({ store }) => store.snapshot().hasUsage);
  const now = useMinuteClock();
  const { limit, isUnanswered } = useSessionLimits(session);
  const agent = useKnownAgent(useSource(), session.agent);
  const context =
    agent?.capabilities.contextUsage === false || contextPercent(session.context) === null
      ? null
      : session.context;
  const showContext = part !== undefined && context !== null;
  if (!hasUsage && !limit && !isUnanswered && !showContext) return null;

  const { share, warns, words } = ringFill(limit, context, now);
  const leave = (next: () => void) => {
    leaving.current = true;
    setOpen(false);
    next();
  };
  const settings = () =>
    openProjectSettings(
      { machine: desk.machine, id: desk.mission },
      { section: "usage" },
      () => trigger.current,
    );
  return (
    <Popover
      label="Usage"
      open={open}
      onOpenChange={(next) => {
        if (next) leaving.current = false;
        setOpen(next);
      }}
      size="medium"
      align="center"
      stayAbove
      finalFocus={() => !leaving.current && (trigger.current ?? true)}
      trigger={
        <IconButton
          ref={trigger}
          label={words}
          className="[--icon-button-icon:16px] data-popup-open:bg-hover"
          icon={
            <svg
              aria-hidden
              viewBox="0 0 16 16"
              fill="none"
              stroke="currentColor"
              className={warns ? "text-appr-badge-fg" : undefined}
            >
              <circle cx="8" cy="8" r="6.75" opacity="0.25" />
              <circle
                cx="8"
                cy="8"
                r="6.75"
                pathLength="100"
                transform="rotate(-90 8 8)"
                strokeDasharray={`${share * 100} 100`}
              />
            </svg>
          }
        />
      }
    >
      {open && (
        <div className="flex min-w-0 flex-col divide-y divide-line text-small [&>*]:py-3 [&>:first-child]:pt-0 [&>:last-child]:pb-0">
          {hasUsage && part !== undefined && <RingThreads desk={desk} part={part} />}
          {showContext && (
            <section className="flex flex-col gap-1">
              <div className="flex flex-wrap items-baseline justify-between gap-x-2">
                <h4 className="text-ui font-medium">Context</h4>
                <span>{contextPercent(context)}% used</span>
              </div>
              <p>
                {count(context.used)} of {count(context.limit)} tokens
              </p>
              {agent?.capabilities.compact && (
                <p className="text-muted">
                  The agent compacts the conversation by itself when the context gets full.
                </p>
              )}
            </section>
          )}
          {limit && (
            <UsedLimits
              limit={limit}
              session={session}
              now={now}
              seeAll={() => leave(showLimits)}
            />
          )}
          {isUnanswered && (
            <div>
              <ChooseLimits onOpen={() => leave(showLimits)} />
            </div>
          )}
          {hasUsage && part === undefined && (
            <RingThreads
              desk={desk}
              onOpen={(id) => leave(() => openThread(desk.machine, desk.mission, id))}
            />
          )}
          {hasUsage && (
            <div>
              <Button size="small" variant="quiet" onClick={() => leave(settings)}>
                See the usage of the project
              </Button>
            </div>
          )}
        </div>
      )}
    </Popover>
  );
}
