import type { Ref } from "react";
import { Button } from "../ui/Button";
import { Failure } from "./rows";

/** A line that says how a project stands, with the one thing that changes it. */
export function StateBar({
  label,
  words,
  action,
  disabled = false,
  failure = "",
  button,
  onPress,
}: {
  label: string;
  words: string;
  action?: string;
  disabled?: boolean;
  failure?: string;
  button?: Ref<HTMLButtonElement>;
  onPress?: () => void;
}) {
  return (
    <div
      role="group"
      aria-label={label}
      className="flex flex-col gap-1 rounded-sheet border border-line-strong bg-fill px-4 py-2.5"
    >
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 text-muted">
        <span className="min-w-0">{words}</span>
        {action && (
          <Button ref={button} disabled={disabled} focusableWhenDisabled onClick={onPress}>
            {action}
          </Button>
        )}
      </div>
      <Failure>{failure}</Failure>
    </div>
  );
}
