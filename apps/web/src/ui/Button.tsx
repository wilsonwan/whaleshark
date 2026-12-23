import { Button as BaseButton } from "@base-ui/react/button";
import type { ReactNode } from "react";
import { cx, disabledLook, inlineIcon } from "./classes";

export type ButtonVariant = "default" | "primary" | "danger" | "quiet";
export type ButtonSize = "default" | "small";

export interface ButtonProps extends Omit<BaseButton.Props, "className"> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  /** Shown before the label. */
  icon?: ReactNode;
  className?: string;
}

const base = cx(
  "inline-flex max-w-full min-w-0 items-center justify-center rounded-full",
  "font-medium whitespace-nowrap select-none transition-colors",
  inlineIcon,
  disabledLook,
);

const sizes: Record<ButtonSize, string> = {
  default: "h-8.5 gap-2 px-4 text-ui",
  small: "h-7 gap-1.5 px-3 text-small",
};

const variants: Record<ButtonVariant, string> = {
  default: "bg-control text-primary not-data-disabled:hover:bg-control-hover",
  quiet: "text-primary not-data-disabled:hover:bg-hover",
  primary: "bg-accent text-accent-fg not-data-disabled:hover:bg-accent-hover",
  danger: "bg-error text-accent-fg not-data-disabled:hover:opacity-90",
};

/** Leads to another address, in a new tab or in the browser of the computer the person sits at. */
export function ButtonLink({
  href,
  variant = "default",
  children,
}: {
  href: string;
  variant?: ButtonVariant;
  children: ReactNode;
}) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      className={cx(base, sizes.default, variants[variant])}
    >
      <span className="min-w-0 truncate">{children}</span>
    </a>
  );
}

export function Button({
  variant = "default",
  size = "default",
  icon,
  className,
  children,
  ...props
}: ButtonProps) {
  return (
    <BaseButton {...props} className={cx(base, sizes[size], variants[variant], className)}>
      {icon}
      <span className="min-w-0 truncate">{children}</span>
    </BaseButton>
  );
}
