import { Button } from "@base-ui/react/button";
import { Copy, Minus, Square, X } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import type { DesktopWindow } from "../desktop/desktop";
import { cx } from "../ui/classes";
import { Tooltip } from "../ui/Tooltip";

function useMaximised(window: DesktopWindow) {
  const [maximised, setMaximised] = useState(false);
  useEffect(() => {
    let live = true;
    // A change reported while the first read is pending wins over that read.
    let changed = false;
    const unsubscribe = window.onMaximisedChange((next) => {
      changed = true;
      setMaximised(next);
    });
    window.isMaximised().then(
      (next) => {
        if (live && !changed) setMaximised(next);
      },
      () => {},
    );
    return () => {
      live = false;
      unsubscribe();
    };
  }, [window]);
  return maximised;
}

function Control({
  label,
  icon,
  onClick,
  danger = false,
}: {
  label: string;
  icon: ReactNode;
  onClick: () => void;
  danger?: boolean;
}) {
  return (
    <Tooltip content={label}>
      <Button
        aria-label={label}
        onClick={onClick}
        className={cx(
          "inline-flex h-7 w-9 shrink-0 items-center justify-center rounded-md text-muted transition-colors",
          "[&_svg]:size-3.5 [&_svg]:shrink-0 [&_svg]:stroke-[1.75]",
          danger ? "hover:bg-error hover:text-accent-fg" : "hover:bg-hover hover:text-primary",
        )}
      >
        {icon}
      </Button>
    </Tooltip>
  );
}

/** Minimise, Maximise or Restore, and Close, drawn by the app in the desktop window. */
export function WindowControls({ window }: { window: DesktopWindow }) {
  const maximised = useMaximised(window);
  return (
    <div className="flex items-center gap-0.5">
      <Control label="Minimise" icon={<Minus />} onClick={() => window.minimise()} />
      <Control
        label={maximised ? "Restore" : "Maximise"}
        icon={maximised ? <Copy className="-scale-x-100" /> : <Square />}
        onClick={() => window.toggleMaximise()}
      />
      <Control label="Close" icon={<X />} onClick={() => window.close()} danger />
    </div>
  );
}
