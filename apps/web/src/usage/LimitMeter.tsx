import { useState } from "react";
import { showView } from "../history";
import { writeSavedSetting } from "../saved-settings";
import { useMinuteClock } from "../sessions";
import { Button } from "../ui/Button";
import { MeterButton } from "../ui/Meter";
import { Popover } from "../ui/Popover";
import { Revealed } from "../ui/Revealed";
import { windowName } from "./dashboard";
import { resetTime } from "./LimitStop";
import { currentLeft, isLow, type TightestLimit } from "./tightest";

const periods = new Map<number | null, string>([
  [18_000_000, "5 hours"],
  [604_800_000, "Week"],
]);

export function showLimits() {
  writeSavedSetting("usage.figures", "Limits");
  showView({ kind: "usage" });
}

/** Leads to the question whether the limits may be read. */
export function ChooseLimits({ onOpen = showLimits }: { onOpen?: () => void }) {
  return (
    <Button variant="quiet" size="small" className="self-start" onClick={onOpen}>
      Show plan limits…
    </Button>
  );
}

/** What is left of a limit. Press it for all of them. */
export function LimitMeter({ limit: { tightest, windows, agent } }: { limit: TightestLimit }) {
  const now = useMinuteClock();
  const [open, setOpen] = useState(false);
  const reset = tightest ? resetTime(tightest.window.resetsAt, now) : undefined;
  return (
    <Popover
      label="Limits"
      side="bottom"
      size="large"
      open={open}
      onOpenChange={setOpen}
      trigger={
        tightest ? (
          <MeterButton
            name={
              periods.get(tightest.window.lengthMs) ?? <Revealed text={tightest.window.label} />
            }
            share={tightest.left / 100}
            tone={isLow(tightest.left) ? "warning" : "normal"}
            figure={`${tightest.left}% left`}
            detail={isLow(tightest.left) ? reset : undefined}
            title={reset}
          />
        ) : (
          <Button variant="quiet" size="small">
            Limits
          </Button>
        )
      }
    >
      <ul className="divide-y divide-line text-small">
        {windows.map((item) => {
          const remaining = currentLeft(item, now);
          return (
            <li key={item.id} className="py-2 first:pt-0">
              <div className="flex justify-between gap-2">
                <span className="wrap-anywhere">
                  <Revealed text={windowName(agent, item)} />
                </span>
                {remaining !== null && (
                  <span className={isLow(remaining) ? "shrink-0 text-appr-badge-fg" : "shrink-0"}>
                    {remaining}% left
                  </span>
                )}
              </div>
              <p className="text-muted">{resetTime(item.resetsAt, now)}</p>
            </li>
          );
        })}
      </ul>
      <Button size="small" onClick={showLimits}>
        Usage
      </Button>
    </Popover>
  );
}
