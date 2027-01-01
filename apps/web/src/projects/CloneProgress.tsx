import { useEffect, useRef, useState } from "react";
import { sizeText } from "../composer";
import type { Clone } from "../sessions";
import { Progress } from "../ui/Progress";

export const phases = {
  connecting: "Connecting",
  counting: "Preparing",
  compressing: "Preparing",
  receiving: "Downloading",
  resolving: "Unpacking",
  "checking-out": "Writing the files",
};

export function CloneProgress({ job }: { job: Extract<Clone, { state: "running" }> }) {
  const { phase, percent, received } = job;
  const [shown, setShown] = useState({ phase, percent, received });
  const last = useRef(Date.now());
  useEffect(() => {
    if (shown.phase === phase && shown.percent === percent && shown.received === received) return;
    const update = () => {
      last.current = Date.now();
      setShown({ phase, percent, received });
    };
    const remaining = last.current + 250 - Date.now();
    if (remaining <= 0) return update();
    const timer = setTimeout(update, remaining);
    return () => clearTimeout(timer);
  }, [phase, percent, received, shown]);
  return (
    <div className="flex flex-col gap-1.5">
      <p className="flex flex-wrap gap-x-2 text-muted">
        <span role="status">{phases[shown.phase]}</span>
        <span>
          {[
            shown.percent !== null && `${shown.percent}%`,
            shown.received !== null && sizeText(shown.received),
          ]
            .filter(Boolean)
            .join(" · ")}
        </span>
      </p>
      <Progress aria-label="Clone progress" value={shown.percent} />
    </div>
  );
}
