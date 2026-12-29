import { useAgentLooks } from "../../agent-line";
import type { Session } from "../../sessions";
import { Button } from "../../ui/Button";
import { Revealed } from "../../ui/Revealed";
import { agentName, planName, windowName } from "../../usage/dashboard";
import { resetTime } from "../../usage/LimitStop";
import { currentLeft, isLow, type TightestLimit } from "../../usage/tightest";
import { percentUsed } from "./ring-fill";

export function UsedLimits({
  limit: { agent, windows, plan },
  session,
  now,
  seeAll,
}: {
  limit: TightestLimit;
  session: Session;
  now: number;
  seeAll: () => void;
}) {
  const look = useAgentLooks();
  const name =
    look(agent).name ?? (session.agentName === agent ? agentName(agent) : session.agentName);
  const knownPlan = planName(agent, plan);
  return (
    <section className="flex min-w-0 flex-col gap-2">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 wrap-anywhere">
          <h4 className="text-ui font-medium">
            Limits of <Revealed text={name} />
          </h4>
          {knownPlan && (
            <p className="text-muted">
              <Revealed text={knownPlan} />
            </p>
          )}
        </div>
        <Button variant="quiet" size="small" onClick={seeAll}>
          See all
        </Button>
      </div>
      <ul className="flex flex-col gap-3">
        {windows.map((item) => {
          const left = currentLeft(item, now);
          const low = left !== null && isLow(left);
          return (
            <li key={item.id} className="flex flex-col gap-1">
              <div className="flex flex-wrap justify-between gap-x-2">
                <span className="min-w-0 wrap-anywhere">
                  <Revealed text={windowName(agent, item)} />
                </span>
                {left !== null && (
                  <span className={low ? "text-appr-badge-fg" : undefined}>
                    {percentUsed(left)}% used
                  </span>
                )}
              </div>
              <p className="text-muted">{resetTime(item.resetsAt, now)}</p>
              {left !== null && (
                <div aria-hidden className="h-1 overflow-hidden rounded-full bg-line">
                  <div
                    className={low ? "h-full bg-appr-badge-fg" : "h-full bg-muted"}
                    style={{ width: `${percentUsed(left)}%` }}
                  />
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
