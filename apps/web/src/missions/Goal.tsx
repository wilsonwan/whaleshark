import type { Mission } from "@whaleshark/protocol";
import { useLayoutEffect, useRef, useState } from "react";
import { Revealed } from "../ui/Revealed";
import { cx } from "../ui/classes";
import { ItemRow } from "./rows";
import type { MissionRow } from "../sessions";
import { progressWords } from "./words";

/** The goal of a project, or a word that it has none. */
export function GoalOf({ mission }: { mission: Mission }) {
  if (!mission.standIn?.includes("goal")) return <Goal goal={mission.goal} />;
  return (
    <section aria-label="Goal" className="flex min-w-0 flex-col items-start gap-1">
      <h2 className="text-small text-muted">Goal</h2>
      <p className="text-muted">There is no goal yet.</p>
    </section>
  );
}

/** The goal of a project in at most three lines, and all of it after a press when it was cut. */
function Goal({ goal }: { goal: string }) {
  const words = useRef<HTMLParagraphElement>(null);
  const [isCut, setCut] = useState(false);
  const [isWhole, setWhole] = useState(false);
  useLayoutEffect(() => {
    const element = words.current;
    if (!element || isWhole) return;
    const measure = () => setCut(element.scrollHeight > element.clientHeight);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [goal, isWhole]);
  return (
    <section aria-label="Goal" className="flex min-w-0 flex-col items-start gap-1">
      <h2 className="text-small text-muted">Goal</h2>
      <p
        ref={words}
        className={cx("w-full whitespace-pre-wrap wrap-anywhere", !isWhole && "line-clamp-3")}
      >
        <Revealed text={goal} controls />
      </p>
      {(isCut || isWhole) && (
        <button
          type="button"
          aria-expanded={isWhole}
          className="-mx-1.5 min-h-7 rounded-row px-1.5 text-small text-muted hover:bg-hover hover:text-primary"
          onClick={() => setWhole(!isWhole)}
        >
          {isWhole ? "Show less" : "Show all"}
        </button>
      )}
    </section>
  );
}

/** The goal of a project that has an end, and how far it is. */
export function GoalCard({
  mission,
  data: { done, total },
  write,
}: {
  mission: Mission;
  data: MissionRow["data"];
  write: ((text: string) => void) | undefined;
}) {
  const { reached } = mission;
  return (
    <div className="flex min-w-0 flex-col gap-2 rounded-card border border-line px-4 py-3">
      <GoalOf mission={mission} />
      {reached ? (
        <>
          <p className="flex items-center gap-2.5 font-medium">
            <span aria-hidden data-mark="done" className="size-2 rounded-full bg-done" />
            Goal reached
          </p>
          <p className="max-h-60 overflow-y-auto text-small whitespace-pre-wrap text-muted wrap-anywhere">
            <Revealed text={reached.how} controls />
          </p>
          {write && reached.next.length > 0 && (
            <ul aria-label="What could come next" className="flex flex-col gap-1">
              {reached.next.map((next) => (
                <ItemRow
                  key={next}
                  tone="next"
                  title={next}
                  onOpen={() => write(`Go on with this: ${next}`)}
                />
              ))}
            </ul>
          )}
        </>
      ) : (
        total > 0 && (
          <>
            <div aria-hidden className="mt-1 h-1 overflow-hidden rounded-full bg-line-strong">
              <div
                className="h-full rounded-full bg-done transition-[width]"
                style={{ width: `${(done / total) * 100}%` }}
              />
            </div>
            <p className="text-small text-muted">{progressWords({ done, total })}</p>
          </>
        )
      )}
    </div>
  );
}
