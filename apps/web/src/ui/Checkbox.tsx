import { Checkbox as BaseCheckbox } from "@base-ui/react/checkbox";
import { Check } from "lucide-react";
import type { ReactNode } from "react";
import { controlLabel, cx, disabledLook } from "./classes";

export interface CheckboxProps extends Omit<BaseCheckbox.Root.Props, "className" | "children"> {
  label?: ReactNode;
  className?: string;
}

export function Checkbox({ label, className, ...props }: CheckboxProps) {
  const box = (
    <BaseCheckbox.Root
      {...props}
      className={cx(
        "flex size-3.5 shrink-0 items-center justify-center rounded-sm border border-line-strong bg-elevated",
        "text-accent-fg transition-colors data-checked:border-accent data-checked:bg-accent",
        label === undefined && disabledLook,
        label === undefined && className,
      )}
    >
      <BaseCheckbox.Indicator className="flex data-unchecked:hidden">
        <Check className="size-2.5" strokeWidth={3.5} />
      </BaseCheckbox.Indicator>
    </BaseCheckbox.Root>
  );
  if (label === undefined) return box;
  return (
    <label className={cx(controlLabel, className)}>
      {box}
      <span className="min-w-0 truncate">{label}</span>
    </label>
  );
}
