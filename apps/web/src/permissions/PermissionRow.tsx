import type { Agent } from "../sessions";
import { SegmentedControl } from "../ui/SegmentedControl";
import { ModeIcon } from "./ModeIcon";
import { modeName, modeSummaries, permissionModes, type PermissionMode } from "./modes";

const enforcedByApp = "Whaleshark enforces this mode, not the agent.";

export interface PermissionRowProps {
  agent: Agent;
  /** Null until one is chosen. */
  mode: string | null;
  /** The mode a switch that still runs goes to. */
  next?: PermissionMode;
  disabled: boolean;
  /** Why a mode cannot be chosen, or undefined when it can. */
  refusal?: (mode: PermissionMode) => string | undefined;
  onChoose?: (mode: PermissionMode) => void;
}

export function PermissionRow({
  agent,
  mode,
  next,
  disabled,
  refusal,
  onChoose,
}: PermissionRowProps) {
  const offered = permissionModes.flatMap(
    (known) => agent.modes?.find((candidate) => candidate.mode === known) ?? [],
  );
  const fixed = offered.length === 1 && offered[0]!.mode === mode;
  return (
    <div
      role="group"
      aria-label="Permissions"
      className="flex items-center justify-between gap-3 px-2 py-1"
    >
      <div className="flex min-w-0 flex-col">
        <span className="font-medium">Permissions</span>
        <span aria-live="polite" data-permission-mode="" className="truncate text-muted">
          {next
            ? `Changing to ${modeName(next)}…`
            : mode === null
              ? "Not chosen yet"
              : modeName(mode)}
        </span>
      </div>
      {!fixed && (
        <SegmentedControl
          aria-label="Permission mode"
          value={mode ?? ""}
          disabled={disabled}
          onValueChange={(chosen) => onChoose?.(chosen as PermissionMode)}
          options={offered.map(({ mode, enforcedBy }) => {
            const reason = refusal?.(mode);
            return {
              value: mode as string,
              label: `${modeName(mode)}: ${modeSummaries[mode]}`,
              icon: <ModeIcon mode={mode} />,
              disabled: reason !== undefined,
              iconOnly: true,
              detail: reason ?? (enforcedBy === "app" ? enforcedByApp : undefined),
            };
          })}
        />
      )}
    </div>
  );
}
