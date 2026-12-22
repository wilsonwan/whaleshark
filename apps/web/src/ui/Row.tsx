import { Button as BaseButton } from "@base-ui/react/button";
import { useId, type ReactNode } from "react";
import { cx, inlineIcon } from "./classes";

export interface RowProps {
  icon?: ReactNode;
  title: ReactNode;
  /** A second line under the title, in smaller, muted text. */
  detail?: ReactNode;
  /** Shown at the end. It may hold controls, which work apart from the row. */
  end?: ReactNode;
  /** Makes the whole row one button. */
  onClick?: () => void;
  /** Marks the row as the one that is open. */
  chosen?: boolean;
  disabled?: boolean;
  className?: string;
}

export function Row({
  icon,
  title,
  detail,
  end,
  onClick,
  chosen = false,
  disabled = false,
  className,
}: RowProps) {
  const detailId = useId();
  return (
    <div
      className={cx(
        "relative flex min-h-9 min-w-0 items-center gap-2.5 rounded-row px-2.5 py-1.5 transition-colors",
        chosen ? "bg-chosen" : onClick && !disabled && "hover:bg-hover",
        disabled && "opacity-45",
        className,
      )}
    >
      {icon ? <span className={cx("flex shrink-0 text-muted", inlineIcon)}>{icon}</span> : null}
      <div className="flex min-w-0 flex-1 flex-col">
        {onClick ? (
          <BaseButton
            disabled={disabled}
            aria-current={chosen || undefined}
            aria-describedby={detail ? detailId : undefined}
            onClick={onClick}
            className={cx(
              "min-w-0 cursor-default truncate text-left text-ui outline-none",
              "after:absolute after:inset-0 after:rounded-row after:outline-accent focus-visible:after:outline-2",
            )}
          >
            {title}
          </BaseButton>
        ) : (
          <span className="min-w-0 truncate text-ui">{title}</span>
        )}
        {detail ? (
          <span id={detailId} className="min-w-0 truncate text-small text-muted">
            {detail}
          </span>
        ) : null}
      </div>
      {end ? (
        <div className="pointer-events-none relative z-1 flex shrink-0 items-center gap-1.5 text-small text-muted [&_:is(a,button,input,label,[role])]:pointer-events-auto">
          {end}
        </div>
      ) : null}
    </div>
  );
}
