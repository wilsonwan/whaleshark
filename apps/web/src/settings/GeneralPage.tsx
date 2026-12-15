import {
  groupingItems,
  useSidebarGrouping,
  setSidebarGrouping,
} from "../sessions/sidebar-grouping";
import { UpdateSettings } from "../update/Updates";
import { ForwardSetting } from "./ForwardSetting";
import { appVersionLabel } from "./app-version";
import { useDesktop } from "../connection/ServerSetup";
import { MachineWorktrees } from "./MachineWorktrees";
import { Monitor, Moon, Sun } from "lucide-react";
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
import {
  fontPresetLabels,
  fontPresets,
  modeLabels,
  modes,
  setAppearance,
  uiScaleLabels,
  uiScales,
  useAppearance,
  type UiScale,
} from "../theme/appearance";
import { SegmentedControl } from "../ui/SegmentedControl";
import { Select, type SelectItem } from "../ui/SearchSelect";
import { useSelectAction } from "../ui/useSelectAction";
import { SettingsGroup, SettingsPageBody, SettingsRow } from "./SettingsGroup";

const modeIcons = { system: <Monitor />, light: <Sun />, dark: <Moon /> };
const modeOptions = modes.map((mode) => ({
  value: mode,
  label: modeLabels[mode],
  icon: modeIcons[mode],
}));

const fontItems = fontPresets.map((font) => ({ value: font, label: fontPresetLabels[font] }));

const scalePercent: Record<UiScale, number> = { compact: 92, default: 100, comfortable: 108 };
const scaleItems = uiScales.map((scale) => ({
  value: scale,
  label: `${uiScaleLabels[scale]} (${scalePercent[scale]}%)`,
}));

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

function SecurityDefaults() {
  const state = useSourceState();
  const owner = state?.machines.find((m) => m.id === (state.filter ?? "local"));
  const settings = state?.settings ?? null;
  return (
    <SettingsGroup title="Security and session defaults">
      {owner && <p className="px-3.5 text-muted">On {owner.name}</p>}
      <MachineSetting<PermissionMode>
        name="Default permission mode"
        description="New sessions start in this mode, or in the nearest mode their agent offers."
        items={defaultModeOptions}
        value={settings?.defaultPermissionMode ?? null}
        change={(defaultPermissionMode) => ({ defaultPermissionMode })}
      />
      <MachineSetting<ProjectTrust>
        name="Default project trust"
        description="What a newly added project starts with."
        items={trustItems}
        value={settings?.defaultProjectTrust ?? null}
        change={(defaultProjectTrust) => ({ defaultProjectTrust })}
      />
      <ForwardSetting />
      {settings === null ? (
        <p className="px-3.5 py-1.5 text-small text-muted">
          Connect to the machine to change these.
        </p>
      ) : null}
    </SettingsGroup>
  );
}

export function GeneralPage() {
  const { app, sandboxOff } = useDesktop();
  const appearance = useAppearance();
  const grouping = useSidebarGrouping();
  return (
    <SettingsPageBody>
      <SettingsGroup title="Appearance">
        <SettingsRow
          name="Colour mode"
          description="System follows the light or dark setting of this computer."
          control={(id) => (
            <SegmentedControl
              aria-labelledby={id}
              options={modeOptions}
              value={appearance.mode}
              onValueChange={(mode) => setAppearance({ mode })}
            />
          )}
        />
        <SettingsRow
          name="Font"
          description="The typeface for the interface and for code."
          control={(id) => (
            <Select
              aria-labelledby={id}
              className="w-56"
              items={fontItems}
              value={appearance.font}
              onValueChange={(font) => setAppearance({ font })}
            />
          )}
        />
        <SettingsRow
          name="Group sessions by"
          description="Organize the sidebar below pinned sessions."
          control={(id) => (
            <Select
              aria-labelledby={id}
              className="w-56"
              items={groupingItems}
              value={grouping}
              onValueChange={setSidebarGrouping}
            />
          )}
        />
        <SettingsRow
          name="UI scale"
          description="The size of text and controls."
          control={(id) => (
            <Select
              aria-labelledby={id}
              className="w-56"
              items={scaleItems}
              value={appearance.scale}
              onValueChange={(scale) => setAppearance({ scale })}
            />
          )}
        />
      </SettingsGroup>
      <SecurityDefaults />
      <MachineWorktrees />
      <UpdateSettings />
      {app && (
        <SettingsGroup title="About">
          <SettingsRow
            name="App version"
            control={() => <span>{appVersionLabel(app.version)}</span>}
          />
          {sandboxOff && (
            <p className="px-3.5 py-1.5 text-small text-muted">
              Chromium’s sandbox is off because this system blocks user namespaces.
            </p>
          )}
        </SettingsGroup>
      )}
    </SettingsPageBody>
  );
}
