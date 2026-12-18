import type { ReactNode } from "react";
import { cx } from "./classes";

export type BadgeVariant = "neutral" | "accent" | "approval";

const variants: Record<BadgeVariant, string> = {
  neutral: "border-transparent bg-surface-2 text-meta text-muted",
  accent: "border-accent-border bg-accent-soft text-meta text-accent",
  approval: "border-transparent bg-appr-badge text-micro text-appr-badge-fg uppercase",
};

export function Badge({
  variant = "neutral",
  className,
  children,
}: {
  variant?: BadgeVariant;
  className?: string;
  children: ReactNode;
}) {
  return (
    <span
      className={cx(
        "inline-flex max-w-full min-w-0 items-center rounded-sm border px-1.25 whitespace-nowrap",
        variants[variant],
        className,
      )}
    >
      <span className="min-w-0 truncate">{children}</span>
    </span>
  );
}
