import { Toggle } from "@base-ui/react/toggle";
import { ToggleGroup } from "@base-ui/react/toggle-group";
import type { Agent } from "../sessions";
import { ModeIcon } from "./ModeIcon";
import { modeName, modeSummaries, permissionModes, type PermissionMode } from "./modes";

const enforcedByApp = "Whaleshark enforces this mode, not the agent.";

export interface PermissionRowProps {
  agent: Agent;
  mode: string | null;
  disabled: boolean;
  refusal?: (mode: PermissionMode) => string | undefined;
  onChoose?: (mode: PermissionMode) => void;
}

export function PermissionRow({ agent, mode, disabled, refusal, onChoose }: PermissionRowProps) {
  const offered = permissionModes.flatMap(
    (known) => agent.modes?.find((candidate) => candidate.mode === known) ?? [],
  );
  const fixed = offered.length === 1 && offered[0]?.mode === mode ? offered[0] : undefined;
  if (fixed)
    return (
      <div className="p-2">
        {modeName(fixed.mode)} · {modeSummaries[fixed.mode]}
        {fixed.enforcedBy === "app" && <p className="text-muted">{enforcedByApp}</p>}
      </div>
    );
  return (
    <ToggleGroup
      aria-label="Permission mode"
      orientation="vertical"
      onKeyDown={(event) => {
        if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
        const rows = [...event.currentTarget.querySelectorAll("button")];
        const index = rows.findIndex((row) => row === event.target);
        if (index < 0) return;
        event.preventDefault();
        rows.at((index + (event.key === "ArrowLeft" ? -1 : 1)) % rows.length)?.focus();
      }}
      className="flex flex-col gap-1"
      value={mode ? [mode] : []}
      onValueChange={([value]) => {
        const chosen = offered.find((item) => item.mode === value);
        if (chosen && !disabled && !refusal?.(chosen.mode)) onChoose?.(chosen.mode);
      }}
    >
      {offered.map(({ mode: value, enforcedBy }) => {
        const reason = refusal?.(value);
        const detail = reason ?? (enforcedBy === "app" ? enforcedByApp : undefined);
        return (
          <Toggle
            key={value}
            value={value}
            aria-label={`${modeName(value)}: ${modeSummaries[value]}`}
            aria-description={detail}
            aria-disabled={disabled || !!reason || undefined}
            className="flex items-start gap-2 rounded-row p-2 text-left hover:bg-hover aria-pressed:bg-accent-soft aria-pressed:text-accent aria-disabled:cursor-default aria-disabled:opacity-60"
          >
            <ModeIcon mode={value} aria-hidden className="mt-0.5 size-4 shrink-0" />
            <span>
              <span className="font-medium">{modeName(value)}</span>
              <span className="block text-muted">{modeSummaries[value]}</span>
              {detail && <span className="block text-muted">{detail}</span>}
            </span>
          </Toggle>
        );
      })}
    </ToggleGroup>
  );
}
