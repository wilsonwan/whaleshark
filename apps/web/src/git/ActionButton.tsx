import { LoaderCircle } from "lucide-react";
import type { ReactNode } from "react";
import { Button, type ButtonVariant } from "../ui/Button";
import { Tooltip } from "../ui/Tooltip";
import type { Availability } from "./model";

export function ActionButton({
  label,
  tooltip,
  icon,
  availability,
  busy = false,
  variant,
  onClick,
}: {
  label: string;
  tooltip: string;
  icon: ReactNode;
  availability: Availability;
  busy?: boolean;
  variant?: ButtonVariant;
  onClick: () => void;
}) {
  return (
    <Tooltip content={availability.enabled ? tooltip : availability.reason}>
      <Button
        variant={variant}
        disabled={!availability.enabled}
        focusableWhenDisabled
        aria-busy={busy || undefined}
        icon={busy ? <LoaderCircle aria-hidden data-spinner className="animate-spin" /> : icon}
        onClick={onClick}
      >
        {label}
      </Button>
    </Tooltip>
  );
}
