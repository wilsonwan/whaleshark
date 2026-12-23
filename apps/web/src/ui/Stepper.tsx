import { Minus, Plus, RotateCcw } from "lucide-react";
import { useRef } from "react";
import { cx } from "./classes";
import { IconButton } from "./IconButton";
import { useUnderPointer } from "./under-pointer";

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
  /** Its steps move the page. The pressed button then stays under the pointer until that leaves. */
  movesPage?: boolean;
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
  movesPage = false,
  className,
}: StepperProps) {
  const root = useRef<HTMLDivElement>(null);
  const { place, hold, release } = useUnderPointer(root);
  const step = (label: string, icon: React.ReactNode, next: number | undefined) => (
    <IconButton
      label={`${name}: ${label}`}
      tooltip={label === "smaller" ? "Smaller" : "Larger"}
      icon={icon}
      data-step={label}
      disabled={next === undefined}
      focusableWhenDisabled
      onClick={(event) => {
        if (next === undefined) return;
        if (movesPage) hold(event);
        onValueChange(next);
      }}
    />
  );
  const control = (
    <div
      ref={root}
      popover={place ? "manual" : undefined}
      role="group"
      aria-label={name}
      className={cx(
        "flex items-center gap-1",
        place &&
          "fixed inset-auto m-0 overflow-visible rounded-full border-0 bg-(--bg-sheet) p-0 text-inherit",
        className,
      )}
    >
      {onReset && (
        <IconButton
          label={`${name}: reset`}
          tooltip="Reset"
          icon={<RotateCcw />}
          onClick={() => {
            root.current?.querySelector<HTMLElement>('[data-step="larger"]')?.focus();
            release();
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
  return movesPage ? <div style={place}>{control}</div> : control;
}
