import { Toggle } from "@base-ui/react/toggle";
import { ToggleGroup } from "@base-ui/react/toggle-group";
import { useState, type ReactNode } from "react";
import { Tooltip } from "./Tooltip";
import { cx, disabledLook, inlineIcon } from "./classes";

interface OptionBase<Value extends string> {
  value: Value;
  disabled?: boolean;
}

interface NamedOption<Value extends string> extends OptionBase<Value> {
  label: ReactNode;
  icon?: ReactNode;
  iconOnly?: false;
}

/** Its label is its spoken name and its tooltip. Disabled, it can still take focus to be read. */
interface IconOption<Value extends string> extends OptionBase<Value> {
  label: string;
  icon: ReactNode;
  iconOnly: true;
  /** A second line in the tooltip, such as why the option is disabled. */
  detail?: string | undefined;
}

export type SegmentedOption<Value extends string> = NamedOption<Value> | IconOption<Value>;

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

const segment = cx(
  "inline-flex h-7 max-w-60 min-w-0 items-center gap-1.5 rounded-full px-3",
  "text-small font-medium whitespace-nowrap text-muted transition-colors select-none",
  "not-data-disabled:not-aria-disabled:hover:text-primary",
  "data-pressed:bg-control-chosen data-pressed:text-primary",
  inlineIcon,
);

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
        if (!chosen || disabled || chosen.disabled) return;
        setUncontrolled(chosen.value);
        onValueChange?.(chosen.value);
      }}
      disabled={disabled && !options.some((option) => option.iconOnly)}
      className={cx(
        "inline-flex max-w-full min-w-0 items-center gap-0.5 rounded-full bg-control p-0.75",
        disabledLook,
        className,
      )}
    >
      {options.map((option) =>
        option.iconOnly ? (
          <Tooltip
            key={option.value}
            side="top"
            content={
              <>
                {option.label}
                {option.detail && <span className="block text-muted">{option.detail}</span>}
              </>
            }
          >
            <Toggle
              value={option.value}
              aria-label={option.label}
              aria-description={option.detail}
              aria-disabled={disabled || option.disabled || undefined}
              className={cx(segment, "aria-disabled:cursor-default aria-disabled:opacity-45")}
            >
              {option.icon}
            </Toggle>
          </Tooltip>
        ) : (
          <Toggle
            key={option.value}
            value={option.value}
            disabled={option.disabled}
            className={cx(segment, !disabled && disabledLook)}
          >
            {option.icon}
            <span className="min-w-0 truncate">{option.label}</span>
          </Toggle>
        ),
      )}
    </ToggleGroup>
  );
}
