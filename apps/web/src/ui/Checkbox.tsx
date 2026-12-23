import { Checkbox as BaseCheckbox } from "@base-ui/react/checkbox";
import { Check } from "lucide-react";
import type { ReactNode } from "react";
import { controlLabel, cx, disabledLook } from "./classes";
import { OptionText } from "./OptionText";

export interface CheckboxProps extends Omit<BaseCheckbox.Root.Props, "className" | "children"> {
  label?: ReactNode;
  /**
    Shown after the label in muted text, or below it where the line has no room. Giving one, even null, lets the label wrap
    onto more lines instead of being cut.
  */
  description?: ReactNode;
  className?: string;
}

export function Checkbox({ label, description, className, ...props }: CheckboxProps) {
  const box = (
    <BaseCheckbox.Root
      {...props}
      className={cx(
        "flex size-4 shrink-0 items-center justify-center rounded-mark border border-line-strong bg-control",
        "text-accent-fg transition-colors data-checked:border-accent data-checked:bg-accent",
        label === undefined && disabledLook,
        label === undefined && className,
        description !== undefined && "mt-0.5",
      )}
    >
      <BaseCheckbox.Indicator className="flex data-unchecked:hidden">
        <Check className="size-3" strokeWidth={3.5} />
      </BaseCheckbox.Indicator>
    </BaseCheckbox.Root>
  );
  if (label === undefined) return box;
  return (
    <label className={cx(controlLabel, description !== undefined && "items-start", className)}>
      {box}
      <OptionText label={label} description={description} />
    </label>
  );
}
