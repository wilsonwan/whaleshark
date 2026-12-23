import type { ComponentProps, ReactNode } from "react";
import { cx } from "../ui/classes";

const line =
  "flex min-h-8 w-full min-w-0 items-center gap-2.5 rounded-row px-2 text-left text-small";

interface LineParts {
  icon: ReactNode;
  children: ReactNode;
  end?: ReactNode;
}

function Parts({ icon, children, end }: LineParts) {
  return (
    <>
      <span className="grid w-4 shrink-0 place-items-center text-muted [&_svg]:size-4 [&_svg]:stroke-[1.75]">
        {icon}
      </span>
      <span className="min-w-0 flex-1 truncate">{children}</span>{" "}
      {end ? <span className="max-w-1/2 shrink-0 truncate text-muted">{end}</span> : null}
    </>
  );
}

export function Line(parts: LineParts) {
  return (
    <div className={line}>
      <Parts {...parts} />
    </div>
  );
}

export function LineButton({
  icon,
  children,
  end,
  ...props
}: LineParts & Omit<ComponentProps<"button">, "className" | "type">) {
  return (
    <button
      {...props}
      type="button"
      className={cx(line, "transition-colors hover:bg-hover data-popup-open:bg-hover")}
    >
      <Parts icon={icon} end={end}>
        {children}
      </Parts>
    </button>
  );
}
