import { Monitor, Moon, Sun } from "lucide-react";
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
import { Select } from "../ui/Select";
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

export function GeneralPage() {
  const appearance = useAppearance();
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
    </SettingsPageBody>
  );
}
