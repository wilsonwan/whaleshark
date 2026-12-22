import { Switch as BaseSwitch } from "@base-ui/react/switch";
import type { ReactNode } from "react";
import { controlLabel, cx, disabledLook } from "./classes";

export interface SwitchProps extends Omit<BaseSwitch.Root.Props, "className" | "children"> {
  label?: ReactNode;
  /** Neither on nor off, because it stands for several values. The next press switches it on. */
  mixed?: boolean;
  className?: string;
}

// ARIA has no mixed state for the switch role.
const mixedState = { role: "checkbox", "aria-checked": "mixed" } as const;

export function Switch({ label, mixed = false, className, ...props }: SwitchProps) {
  const control = (
    <BaseSwitch.Root
      {...props}
      {...(mixed && mixedState)}
      className={cx(
        "inline-flex h-5.5 w-9.5 shrink-0 items-center rounded-full bg-line-strong p-0.75 transition-colors",
        "data-checked:bg-accent",
        label === undefined && disabledLook,
        label === undefined && className,
      )}
    >
      <BaseSwitch.Thumb
        data-thumb
        className={cx(
          "rounded-full bg-muted transition-[translate,background-color] data-checked:translate-x-4 data-checked:bg-accent-fg",
          mixed ? "h-0.5 w-4 translate-x-2" : "size-4",
        )}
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
