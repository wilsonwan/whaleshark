import { Checkbox as BaseCheckbox } from "@base-ui/react/checkbox";
import { Check } from "lucide-react";
import type { ReactNode } from "react";
import { controlLabel, cx, disabledLook } from "./classes";
import { OptionText } from "./OptionText";

export interface CheckboxProps extends Omit<BaseCheckbox.Root.Props, "className" | "children"> {
  label?: ReactNode;
  /**
    Shown below the label in smaller, muted text. Giving one, even null, lets the label wrap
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
        "flex size-3.5 shrink-0 items-center justify-center rounded-sm border border-line-strong bg-elevated",
        "text-accent-fg transition-colors data-checked:border-accent data-checked:bg-accent",
        label === undefined && disabledLook,
        label === undefined && className,
        description !== undefined && "mt-0.5",
      )}
    >
      <BaseCheckbox.Indicator className="flex data-unchecked:hidden">
        <Check className="size-2.5" strokeWidth={3.5} />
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
