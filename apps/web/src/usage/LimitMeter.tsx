import { showView } from "../history";
import { writeSavedSetting } from "../saved-settings";
import { useMinuteClock } from "../sessions";
import { MeterButton } from "../ui/Meter";
import { Revealed } from "../ui/Revealed";
import { resetTime } from "./LimitStop";
import { isLow, type tightestWindow } from "./tightest";

const periods = new Map<number | null, string>([
  [18_000_000, "5 hours"],
  [604_800_000, "Week"],
]);

/** What is left of a limit. Press it for all of them. */
export function LimitMeter({
  limit: { window, left },
}: {
  limit: NonNullable<ReturnType<typeof tightestWindow>>;
}) {
  const now = useMinuteClock();
  return (
    <MeterButton
      name={periods.get(window.lengthMs) ?? <Revealed text={window.label} />}
      share={left / 100}
      tone={isLow(left) ? "warning" : "normal"}
      figure={`${left}% left`}
      title={resetTime(window.resetsAt, now)}
      onClick={() => {
        writeSavedSetting("usage.figures", "Limits");
        showView({ kind: "usage" });
      }}
    />
  );
}
