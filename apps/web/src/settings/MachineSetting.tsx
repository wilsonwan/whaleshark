import { useState } from "react";
import {
  modeName,
  modeNames,
  permissionModes,
  projectTrusts,
  trustNames,
  type PermissionMode,
  type ProjectTrust,
} from "../permissions/modes";
import { useSource, useSourceState, type SettingsChange } from "../sessions/data";
import { Select, type SelectItem } from "../ui/SearchSelect";
import { useSelectAction } from "../ui/useSelectAction";
import { SettingsRow } from "./SettingsGroup";

const defaultModeOptions = permissionModes.map((mode) => ({ value: mode, label: modeNames[mode] }));
const trustItems = projectTrusts.map((trust) => ({ value: trust, label: trustNames[trust] }));

function MachineSetting<Value extends string>({
  name,
  description,
  items,
  value,
  change,
}: {
  name: string;
  description: string;
  items: readonly SelectItem<Value>[];
  value: string | null;
  change: (value: Value) => SettingsChange;
}) {
  const source = useSource();
  const { busy, wrapper, run } = useSelectAction();
  const [failure, setFailure] = useState<string | null>(null);
  const shown: readonly SelectItem<string>[] =
    value === null || items.some((item) => item.value === value)
      ? items
      : [{ value, label: modeName(value), disabled: true }, ...items];
  return (
    <SettingsRow
      name={name}
      description={description}
      failure={failure}
      control={(id) => (
        <div ref={wrapper}>
          <Select
            aria-labelledby={id}
            aria-busy={busy || undefined}
            className="w-56"
            items={shown}
            value={value}
            placeholder="Not available"
            disabled={value === null || busy}
            onValueChange={(next) => {
              setFailure(null);
              void run(() => source.updateSettings(change(next as Value))).then((outcome) => {
                if (!outcome.ok) setFailure(outcome.failure.message);
              });
            }}
          />
        </div>
      )}
    />
  );
}

export function DefaultPermissionMode() {
  const settings = useSourceState()?.settings ?? null;
  return (
    <MachineSetting<PermissionMode>
      name="Default permission mode"
      description="New sessions start in this mode, or in the nearest mode their agent offers."
      items={defaultModeOptions}
      value={settings?.defaultPermissionMode ?? null}
      change={(defaultPermissionMode) => ({ defaultPermissionMode })}
    />
  );
}

export function DefaultProjectTrust() {
  const settings = useSourceState()?.settings ?? null;
  return (
    <MachineSetting<ProjectTrust>
      name="Default project trust"
      description="What a newly added project starts with."
      items={trustItems}
      value={settings?.defaultProjectTrust ?? null}
      change={(defaultProjectTrust) => ({ defaultProjectTrust })}
    />
  );
}

/** Shown in a group of machine settings while the machine's settings are not known. */
export function MachineSettingsUnavailable() {
  const settings = useSourceState()?.settings ?? null;
  return settings === null ? (
    <p className="px-3.5 py-1.5 text-small text-muted">Connect to the machine to change these.</p>
  ) : null;
}
