import { Radio } from "@base-ui/react/radio";
import { RadioGroup as BaseRadioGroup } from "@base-ui/react/radio-group";
import type { ReactNode } from "react";
import { controlLabel, cx } from "./classes";
import { OptionText } from "./OptionText";

export interface RadioOption<Value extends string> {
  value: Value;
  label: ReactNode;
  /**
    Shown below the label in smaller, muted text. Giving one, even null, lets the label wrap
    onto more lines instead of being cut.
  */
  description?: ReactNode;
  disabled?: boolean;
}

export interface RadioGroupProps<Value extends string> {
  options: readonly RadioOption<Value>[];
  /** Null when no option is chosen. */
  value?: Value | null;
  defaultValue?: Value;
  onValueChange?: (value: Value) => void;
  disabled?: boolean;
  "aria-label"?: string;
  "aria-labelledby"?: string;
  className?: string;
}

export function RadioGroup<Value extends string>({
  options,
  value,
  defaultValue,
  onValueChange,
  disabled,
  className,
  ...aria
}: RadioGroupProps<Value>) {
  return (
    <BaseRadioGroup
      {...aria}
      value={value}
      defaultValue={defaultValue}
      onValueChange={(next) => {
        const chosen = options.find((option) => option.value === next);
        if (chosen) onValueChange?.(chosen.value);
      }}
      disabled={disabled}
      className={cx("flex max-w-full min-w-0 flex-col items-start gap-2", className)}
    >
      {options.map((option) => (
        <label
          key={option.value}
          className={cx(
            controlLabel,
            "max-w-full",
            option.description !== undefined && "items-start",
          )}
        >
          <Radio.Root
            value={option.value}
            disabled={option.disabled}
            className={cx(
              "flex size-3.5 shrink-0 items-center justify-center rounded-full border border-line-strong bg-elevated",
              "transition-colors data-checked:border-accent",
              option.description !== undefined && "mt-0.5",
            )}
          >
            <Radio.Indicator className="size-1.5 rounded-full bg-accent data-unchecked:hidden" />
          </Radio.Root>
          <OptionText label={option.label} description={option.description} />
        </label>
      ))}
    </BaseRadioGroup>
  );
}
