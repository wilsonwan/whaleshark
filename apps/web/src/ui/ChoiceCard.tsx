import { Radio } from "@base-ui/react/radio";
import { RadioGroup } from "@base-ui/react/radio-group";
import { Check } from "lucide-react";
import { useId, type ReactNode, type Ref } from "react";
import { cx } from "./classes";

/** The look of a card that stands beside the choices but cannot be chosen. */
export const cardLook = "flex min-w-0 items-center gap-3 rounded-card bg-fill px-3.5 py-3";

export function ChoiceCards<Value extends string>({
  value,
  onValueChange,
  disabled,
  className,
  children,
  ...aria
}: {
  /** Null when no card is chosen. */
  value: Value | null;
  onValueChange: (value: Value) => void;
  disabled?: boolean;
  className?: string;
  ref?: Ref<HTMLDivElement>;
  children: ReactNode;
  "aria-label"?: string;
  "aria-labelledby"?: string;
}) {
  return (
    <RadioGroup
      {...aria}
      value={value}
      onValueChange={(next) => onValueChange(next as Value)}
      disabled={disabled}
      className={className}
    >
      {children}
    </RadioGroup>
  );
}

/** One choice of `ChoiceCards`, chosen by a press anywhere on it. */
export function ChoiceCard({
  value,
  name,
  detail,
  icon,
  picture,
}: {
  value: string;
  name: ReactNode;
  detail?: ReactNode;
  icon?: ReactNode;
  /** Takes the width of the card, above the name. */
  picture?: ReactNode;
}) {
  const id = useId();
  return (
    <Radio.Root
      value={value}
      aria-labelledby={`${id}-name`}
      aria-describedby={detail ? `${id}-detail` : undefined}
      className={cx(
        cardLook,
        "cursor-default text-left outline-2 -outline-offset-2 outline-transparent transition-colors select-none",
        "not-data-disabled:hover:bg-hover data-checked:outline-accent",
        "focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-float",
        "data-disabled:opacity-45",
        picture !== undefined && "flex-col items-stretch",
      )}
    >
      {picture}
      <span className="flex min-w-0 flex-1 items-center gap-3">
        {icon}
        <span className="flex min-w-0 flex-1 flex-col">
          <span id={`${id}-name`} className="text-ui font-medium wrap-anywhere">
            {name}
          </span>
          {detail ? (
            <span id={`${id}-detail`} className="text-small text-muted wrap-anywhere">
              {detail}
            </span>
          ) : null}
        </span>
        <Check
          aria-hidden
          className="size-4 shrink-0 text-accent opacity-0 in-data-checked:opacity-100"
        />
      </span>
    </Radio.Root>
  );
}
