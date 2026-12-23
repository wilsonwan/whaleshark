import { cx } from "../ui/classes";
import { stepNames, type StepId } from "./steps";

export function StepBar({
  steps,
  current,
  isDone,
  canOpen,
  onOpen,
}: {
  steps: readonly StepId[];
  current: StepId;
  isDone: (step: StepId) => boolean;
  canOpen: (step: StepId) => boolean;
  onOpen: (step: StepId) => void;
}) {
  return (
    <nav aria-label="Steps" className="flex flex-col gap-1.5">
      <ol className="flex gap-2">
        {steps.map((step) => {
          const shown = step === current;
          const done = isDone(step);
          return (
            <li key={step} className="min-w-0 flex-auto @max-[34rem]:flex-1">
              <button
                type="button"
                aria-current={shown ? "step" : undefined}
                disabled={!shown && !canOpen(step)}
                title={stepNames[step]}
                aria-label={done && !shown ? `${stepNames[step]}, done` : stepNames[step]}
                onClick={() => onOpen(step)}
                className={cx(
                  "group flex w-full flex-col gap-1.5 rounded-mark py-1 text-left text-small whitespace-nowrap",
                  shown
                    ? "font-semibold text-primary"
                    : "text-muted enabled:hover:text-primary disabled:cursor-default",
                )}
              >
                <span
                  aria-hidden
                  className={cx(
                    "h-1 w-full rounded-full transition-colors",
                    shown ? "bg-accent" : done ? "bg-accent/50" : "bg-fill-strong",
                  )}
                />
                <span className="@max-[34rem]:hidden">{stepNames[step]}</span>
              </button>
            </li>
          );
        })}
      </ol>
      <p aria-hidden className="hidden text-small text-muted @max-[34rem]:block">
        <span className="font-semibold text-primary">{stepNames[current]}</span>
        {` · ${steps.indexOf(current) + 1} of ${steps.length}`}
      </p>
    </nav>
  );
}
