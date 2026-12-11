import { Button as BaseButton } from "@base-ui/react/button";
import { Toggle } from "@base-ui/react/toggle";
import type { ReactNode } from "react";
import { cx, disabledLook } from "./classes";
import { KeyHint } from "./KeyHint";
import { Tooltip } from "./Tooltip";

export type IconButtonVariant = "plain" | "bordered";

export interface IconButtonProps extends Omit<
  BaseButton.Props,
  "className" | "children" | "value"
> {
  /** Required. Shown as the tooltip and used as the accessible name. */
  label: string;
  icon: ReactNode;
  variant?: IconButtonVariant;
  /** The keyboard shortcut of what the button does, shown in its tooltip. */
  shortcut?: string;
  /** Shown as the tooltip in place of the label, to say more than the name does. */
  tooltip?: ReactNode;
  /** Passing any of these makes the button a toggle that can be pressed. */
  pressed?: boolean;
  defaultPressed?: boolean;
  onPressedChange?: (pressed: boolean) => void;
  className?: string;
}

const base = cx(
  "inline-flex size-7 shrink-0 items-center justify-center rounded-md border text-muted transition-colors",
  "[&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:stroke-[1.75]",
  "not-data-disabled:not-data-pressed:hover:bg-hover not-data-disabled:hover:text-primary",
  "data-pressed:border-accent-border data-pressed:bg-accent-soft data-pressed:text-accent",
  "not-data-disabled:data-pressed:hover:text-accent",
  disabledLook,
);

const variants: Record<IconButtonVariant, string> = {
  plain: "border-transparent",
  bordered: "border-line bg-elevated",
};

export function IconButton({
  label,
  icon,
  variant = "plain",
  shortcut,
  tooltip,
  pressed,
  defaultPressed,
  onPressedChange,
  className,
  ...props
}: IconButtonProps) {
  if (!label.trim()) throw new Error("An icon button needs a label.");
  const classes = cx(base, variants[variant], className);
  const pressable =
    pressed !== undefined || defaultPressed !== undefined || onPressedChange !== undefined;
  const control = pressable ? (
    <Toggle
      {...props}
      pressed={pressed}
      defaultPressed={defaultPressed}
      onPressedChange={onPressedChange ? (next) => onPressedChange(next) : undefined}
      aria-label={label}
      className={classes}
    >
      {icon}
    </Toggle>
  ) : (
    <BaseButton {...props} aria-label={label} className={classes}>
      {icon}
    </BaseButton>
  );
  const text = tooltip ?? label;
  const content = shortcut ? (
    <span className="flex items-center gap-2">
      {text}
      <KeyHint>{shortcut}</KeyHint>
    </span>
  ) : (
    text
  );
  return <Tooltip content={content}>{control}</Tooltip>;
}
