import { Button as BaseButton } from "@base-ui/react/button";
import type { ReactNode } from "react";
import { cx, disabledLook, inlineIcon } from "./classes";

export type ButtonVariant = "default" | "primary" | "danger";

export interface ButtonProps extends Omit<BaseButton.Props, "className"> {
  variant?: ButtonVariant;
  /** Shown before the label. */
  icon?: ReactNode;
  className?: string;
}

const base = cx(
  "inline-flex max-w-full min-w-0 items-center justify-center gap-1.5 rounded-md border px-2.75 py-1.25",
  "text-small font-medium whitespace-nowrap select-none transition-colors",
  inlineIcon,
  disabledLook,
);

const variants: Record<ButtonVariant, string> = {
  default: "border-line-strong bg-elevated text-primary not-data-disabled:hover:bg-hover",
  primary: cx(
    "border-btn-primary bg-btn-primary text-btn-primary-fg",
    "not-data-disabled:hover:border-btn-primary-hover not-data-disabled:hover:bg-btn-primary-hover",
  ),
  danger: "border-error bg-error text-btn-primary-fg not-data-disabled:hover:opacity-90",
};

export function Button({ variant = "default", icon, className, children, ...props }: ButtonProps) {
  return (
    <BaseButton {...props} className={cx(base, variants[variant], className)}>
      {icon}
      <span className="min-w-0 truncate">{children}</span>
    </BaseButton>
  );
}
