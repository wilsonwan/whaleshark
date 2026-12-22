import { Button } from "@base-ui/react/button";
import { ChevronDown, ChevronUp, Diamond, X } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import type { DesktopWindow } from "../desktop/desktop";
import { cx } from "../ui/classes";
import { Tooltip } from "../ui/Tooltip";

function useMaximised(window: DesktopWindow) {
  const [maximised, setMaximised] = useState(false);
  useEffect(() => {
    let live = true;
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
          "inline-flex h-7 w-9 shrink-0 items-center justify-center rounded-row text-muted transition-colors",
          "[&_svg]:size-3.5 [&_svg]:shrink-0 [&_svg]:stroke-[1.75]",
          danger ? "hover:bg-error hover:text-accent-fg" : "hover:bg-hover hover:text-primary",
        )}
      >
        {icon}
      </Button>
    </Tooltip>
  );
}

export function WindowControls({ window }: { window: DesktopWindow }) {
  const maximised = useMaximised(window);
  return (
    <div className="flex items-center gap-0.5">
      <Control label="Minimise" icon={<ChevronDown />} onClick={() => window.minimise()} />
      <Control
        label={maximised ? "Restore" : "Maximise"}
        icon={maximised ? <Diamond /> : <ChevronUp />}
        onClick={() => window.toggleMaximise()}
      />
      <Control label="Close" icon={<X />} onClick={() => window.close()} danger />
    </div>
  );
}
