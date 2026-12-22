import { Radio } from "@base-ui/react/radio";
import { RadioGroup } from "@base-ui/react/radio-group";
import { machineIcons, type MachineIcon } from "@whaleshark/protocol";
import { useId, type ReactNode } from "react";
import { cx, inlineIcon } from "../ui/classes";
import { Tooltip } from "../ui/Tooltip";
import { iconChoices } from "./ConnectionIcon";

const automatic = "";

function Choice({ value, label, children }: { value: string; label: string; children: ReactNode }) {
  return (
    <Tooltip content={label}>
      <Radio.Root
        value={value}
        aria-label={label}
        className={cx(
          "flex h-7 min-w-7 shrink-0 cursor-default items-center justify-center gap-1.5 rounded-row border border-line px-1.5 text-small text-muted transition-colors select-none",
          "hover:bg-hover hover:text-primary data-checked:border-accent-border data-checked:bg-accent-soft data-checked:text-accent",
          inlineIcon,
        )}
      >
        {children}
      </Radio.Root>
    </Tooltip>
  );
}

/** `value` is the chosen icon, empty for the detected one, and any other text for no choice here. */
export function IconField({
  value,
  detected,
  onChange,
}: {
  value: string;
  detected: MachineIcon;
  onChange: (icon: MachineIcon | "") => void;
}) {
  const labelId = useId();
  const automaticLabel = `Automatic (${iconChoices[detected].label})`;
  const DetectedIcon = iconChoices[detected].Icon;
  const chosen = machineIcons.find((icon) => icon === value);
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-baseline gap-2 text-small">
        <span id={labelId} className="font-medium">
          Icon
        </span>
        {chosen && <span className="text-muted">{iconChoices[chosen].label}</span>}
      </div>
      <RadioGroup
        aria-labelledby={labelId}
        value={value}
        onValueChange={(next) => {
          if (next === automatic) onChange("");
          const icon = machineIcons.find((known) => known === next);
          if (icon) onChange(icon);
        }}
        className="flex flex-wrap gap-1"
      >
        <Choice value={automatic} label={automaticLabel}>
          <DetectedIcon aria-hidden />
          <span>{automaticLabel}</span>
        </Choice>
        {machineIcons.map((icon) => {
          const { Icon, label } = iconChoices[icon];
          return (
            <Choice key={icon} value={icon} label={label}>
              <Icon aria-hidden />
            </Choice>
          );
        })}
      </RadioGroup>
    </div>
  );
}
