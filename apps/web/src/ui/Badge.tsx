import type { ReactNode } from "react";
import { cx } from "./classes";

export type BadgeVariant = "neutral" | "working" | "accent" | "approval";

const variants: Record<BadgeVariant, string> = {
  neutral: "bg-control text-meta text-muted",
  working: "bg-working-soft text-meta text-working",
  accent: "bg-accent-soft text-meta text-accent",
  approval: "bg-appr-badge text-micro text-appr-badge-fg",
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
        "inline-flex max-w-full min-w-0 items-center rounded-full px-2 py-0.5 whitespace-nowrap",
        variants[variant],
        className,
      )}
    >
      <span className="min-w-0 truncate">{children}</span>
    </span>
  );
}
