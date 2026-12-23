import type { ReactNode } from "react";

export function OptionText({ label, description }: { label: ReactNode; description?: ReactNode }) {
  if (description === undefined) return <span className="min-w-0 truncate">{label}</span>;
  return (
    <span className="flex min-w-0 flex-wrap items-baseline gap-x-1.5 wrap-anywhere">
      <span>{label}</span>
      {description !== null ? <span className="text-muted">{description}</span> : null}
    </span>
  );
}
