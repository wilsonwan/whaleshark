import { Toggle } from "@base-ui/react/toggle";
import { ToggleGroup } from "@base-ui/react/toggle-group";
import { useState, type ReactNode } from "react";
import { cx, disabledLook, inlineIcon } from "./classes";

export interface SegmentedOption<Value extends string> {
  value: Value;
  label: ReactNode;
  icon?: ReactNode;
  disabled?: boolean;
}

export interface SegmentedControlProps<Value extends string> {
  options: readonly SegmentedOption<Value>[];
  value?: Value;
  defaultValue?: Value;
  onValueChange?: (value: Value) => void;
  disabled?: boolean;
  "aria-label"?: string;
  "aria-labelledby"?: string;
  className?: string;
}

/** One value out of a few, picked from segments side by side. */
export function SegmentedControl<Value extends string>({
  options,
  value,
  defaultValue,
  onValueChange,
  disabled,
  className,
  ...aria
}: SegmentedControlProps<Value>) {
  const [uncontrolled, setUncontrolled] = useState(defaultValue ?? options[0]?.value);
  const current = value ?? uncontrolled;
  return (
    <ToggleGroup
      {...aria}
      value={current === undefined ? [] : [current]}
      onValueChange={(pressed) => {
        const chosen = options.find((option) => option.value === pressed[0]);
        // A segment stays selected when it is pressed again.
        if (!chosen) return;
        setUncontrolled(chosen.value);
        onValueChange?.(chosen.value);
      }}
      disabled={disabled}
      className={cx(
        "inline-flex max-w-full min-w-0 items-center gap-0.5 rounded-md border border-line bg-surface p-0.5",
        disabledLook,
        className,
      )}
    >
      {options.map((option) => (
        <Toggle
          key={option.value}
          value={option.value}
          disabled={option.disabled}
          className={cx(
            "inline-flex h-6 max-w-60 min-w-0 items-center gap-1.5 rounded-sm border border-transparent px-2.5",
            "text-small font-medium whitespace-nowrap text-muted transition-colors select-none",
            "not-data-disabled:hover:text-primary",
            "data-pressed:border-line data-pressed:bg-elevated data-pressed:text-primary",
            inlineIcon,
            // A disabled group is dimmed once, as a whole.
            !disabled && disabledLook,
          )}
        >
          {option.icon}
          <span className="min-w-0 truncate">{option.label}</span>
        </Toggle>
      ))}
    </ToggleGroup>
  );
}
