import { Switch as BaseSwitch } from "@base-ui/react/switch";
import type { ReactNode } from "react";
import { controlLabel, cx, disabledLook } from "./classes";

export interface SwitchProps extends Omit<BaseSwitch.Root.Props, "className" | "children"> {
  label?: ReactNode;
  className?: string;
}

export function Switch({ label, className, ...props }: SwitchProps) {
  const control = (
    <BaseSwitch.Root
      {...props}
      className={cx(
        "inline-flex h-4 w-7 shrink-0 items-center rounded-full bg-line-strong p-0.5 transition-colors",
        "data-checked:bg-accent",
        label === undefined && disabledLook,
        label === undefined && className,
      )}
    >
      <BaseSwitch.Thumb
        data-thumb
        className="size-3 rounded-full bg-muted transition-[translate,background-color] data-checked:translate-x-3 data-checked:bg-accent-fg"
      />
    </BaseSwitch.Root>
  );
  if (label === undefined) return control;
  return (
    <label className={cx(controlLabel, className)}>
      {control}
      <span className="min-w-0 truncate">{label}</span>
    </label>
  );
}
