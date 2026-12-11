import { LoaderCircle } from "lucide-react";
import type { ReactNode } from "react";
import { Button, type ButtonVariant } from "../ui/Button";
import { Tooltip } from "../ui/Tooltip";
import type { Availability } from "./model";

/**
  A button that does a Git action. When it cannot be pressed its tooltip says why, and it stays
  in reach of the keyboard, so focus never leaves it as an action starts.
*/
export function ActionButton({
  label,
  hint,
  icon,
  availability,
  busy = false,
  variant,
  onClick,
}: {
  label: string;
  /** The tooltip while the button can be pressed. */
  hint: string;
  icon: ReactNode;
  availability: Availability;
  /** True while the button's own action runs. */
  busy?: boolean;
  variant?: ButtonVariant;
  onClick: () => void;
}) {
  return (
    <Tooltip content={availability.enabled ? hint : availability.reason}>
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
