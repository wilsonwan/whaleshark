import { Check, ChevronRight, Circle, CircleDot, ListTodo } from "lucide-react";
import { useId, useState, type ReactNode } from "react";
import type { PlanStep } from "../sessions";
import { cx } from "../ui/classes";
import { count } from "../ui/count";
import { Revealed } from "../ui/Revealed";
import { Line, LineButton } from "./Line";
import type { Plan } from "./plan";

const icons: Record<PlanStep["state"], ReactNode> = {
  done: <Check aria-hidden className="size-3.5 text-done" />,
  doing: <CircleDot aria-hidden className="size-3.5 text-working" />,
  todo: <Circle aria-hidden className="size-3.5 text-subtle" />,
};
const words: Record<PlanStep["state"], string> = {
  done: "done",
  doing: "in progress",
  todo: "to do",
};

function Step({ step }: { step: PlanStep }) {
  return (
    <li
      aria-label={`${step.text}, ${words[step.state]}`}
      className="flex items-start gap-2.5 px-2 text-small"
    >
      <span className="flex h-[1.4em] w-4 shrink-0 items-center justify-center">
        {icons[step.state]}
      </span>
      <span
        className={cx(
          "min-w-0 wrap-anywhere",
          step.state === "done" && "text-muted line-through",
          step.state === "doing" && "font-medium",
        )}
      >
        <Revealed text={step.text} />
      </span>
    </li>
  );
}

export function openSteps(plan: Plan | null) {
  return plan?.kind === "steps" && plan.steps.some((step) => step.state !== "done");
}

/** The agent's plan: how far it is and the step it is on, or every step. */
export function ToDo({ plan }: { plan: Plan }) {
  const [open, setOpen] = useState(false);
  const list = useId();
  if (plan.kind === "unreadable")
    return (
      <Line icon={<ListTodo />} end="Could not be read">
        To do
      </Line>
    );
  const { steps } = plan;
  const done = steps.filter((step) => step.state === "done").length;
  const current =
    steps.find((step) => step.state === "doing") ?? steps.find((step) => step.state === "todo");
  return (
    <div className="flex flex-col">
      <LineButton
        icon={<ListTodo />}
        aria-expanded={open}
        aria-controls={list}
        onClick={() => setOpen(!open)}
        end={
          <span className="flex items-center gap-1">
            {count(done)} of {count(steps.length)}
            <ChevronRight
              aria-hidden
              className={cx("size-3 transition-[rotate]", open && "rotate-90")}
            />
          </span>
        }
      >
        To do
      </LineButton>
      <ul
        data-quote-body="the plan"
        id={list}
        className="flex select-text flex-col gap-1.5 pt-1 pb-1.5 empty:hidden"
      >
        {open
          ? steps.map((step, index) => <Step key={index} step={step} />)
          : current && <Step step={current} />}
      </ul>
    </div>
  );
}
