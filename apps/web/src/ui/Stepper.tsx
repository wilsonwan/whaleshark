import { Minus, Plus, RotateCcw } from "lucide-react";
import { useRef } from "react";
import { cx } from "./classes";
import { IconButton } from "./IconButton";

export interface StepperProps {
  /** The name of what it changes, such as "Zoom". Its buttons read as "Zoom: smaller". */
  name: string;
  /** The value as it is written, such as "15 px". */
  text: string;
  /** The value one step down or up. Missing at the end. */
  smaller: number | undefined;
  larger: number | undefined;
  onValueChange: (value: number) => void;
  /** Goes back to the default. Missing while the value is the default. */
  onReset?: () => void;
  className?: string;
}

/** Changes a number in steps. */
export function Stepper({
  name,
  text,
  smaller,
  larger,
  onValueChange,
  onReset,
  className,
}: StepperProps) {
  const root = useRef<HTMLDivElement>(null);
  const step = (label: string, icon: React.ReactNode, next: number | undefined) => (
    <IconButton
      label={`${name}: ${label}`}
      tooltip={label === "smaller" ? "Smaller" : "Larger"}
      icon={icon}
      data-step={label}
      disabled={next === undefined}
      focusableWhenDisabled
      onClick={() => next !== undefined && onValueChange(next)}
    />
  );
  return (
    <div
      ref={root}
      role="group"
      aria-label={name}
      className={cx("flex items-center gap-1", className)}
    >
      {onReset && (
        <IconButton
          label={`${name}: reset`}
          tooltip="Reset"
          icon={<RotateCcw />}
          onClick={() => {
            root.current?.querySelector<HTMLElement>('[data-step="larger"]')?.focus();
            onReset();
          }}
        />
      )}
      <div className="flex items-center rounded-full bg-control p-0.5">
        {step("smaller", <Minus />, smaller)}
        <output className="min-w-12 text-center text-small font-medium tabular-nums">{text}</output>
        {step("larger", <Plus />, larger)}
      </div>
    </div>
  );
}
