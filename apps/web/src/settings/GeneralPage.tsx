import {
  groupingItems,
  useSidebarGrouping,
  setSidebarGrouping,
} from "../sessions/sidebar-grouping";
import { rowIconItems, setRowIcon, useRowIcon } from "../sessions/row-icon";
import { Monitor, Moon, Sun } from "lucide-react";
import {
  codeFontLabels,
  codeFonts,
  fontPresetLabels,
  fontPresets,
  modeLabels,
  modes,
  setAppearance,
  textSizeLabels,
  textSizePercent,
  textSizes,
  uiScaleLabels,
  uiScales,
  useAppearance,
  type UiScale,
} from "../theme/appearance";
import { SegmentedControl } from "../ui/SegmentedControl";
import { Switch } from "../ui/Switch";
import { confirmations, setAsksFirst, useAsksFirst, type Confirmation } from "./confirmations";
import { Select } from "../ui/SearchSelect";
import { SidebarEntriesSetting } from "./SidebarEntriesSetting";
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

const sizeItems = textSizes.map((size) => ({
  value: size,
  label: `${textSizeLabels[size]} (${textSizePercent[size]}%)`,
}));
const codeFontItems = codeFonts.map((font) => ({ value: font, label: codeFontLabels[font] }));

export function GeneralPage() {
  const appearance = useAppearance();
  const grouping = useSidebarGrouping();
  const rowIcon = useRowIcon();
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
          description="The typeface for the interface, and for code unless a code font is chosen."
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
        <SettingsRow
          name="Message text"
          description="The size of the text of messages and of the message box."
          control={(id) => (
            <Select
              aria-labelledby={id}
              className="w-56"
              items={sizeItems}
              value={appearance.messageSize}
              onValueChange={(messageSize) => setAppearance({ messageSize })}
            />
          )}
        />
        <SettingsRow
          name="Code size"
          description="The size of code in messages, diffs, files and terminals."
          control={(id) => (
            <Select
              aria-labelledby={id}
              className="w-56"
              items={sizeItems}
              value={appearance.codeSize}
              onValueChange={(codeSize) => setAppearance({ codeSize })}
            />
          )}
        />
        <SettingsRow
          name="Code font"
          control={(id) => (
            <Select
              aria-labelledby={id}
              className="w-56"
              items={codeFontItems}
              value={appearance.codeFont}
              onValueChange={(codeFont) => setAppearance({ codeFont })}
            />
          )}
        />
      </SettingsGroup>
      <SettingsGroup title="Sidebar">
        <SidebarEntriesSetting />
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
          name="Icon in session lists"
          description="The icon in front of each session: its project's or its agent's."
          control={(id) => (
            <SegmentedControl
              aria-labelledby={id}
              options={rowIconItems}
              value={rowIcon}
              onValueChange={setRowIcon}
            />
          )}
        />
      </SettingsGroup>
      <SettingsGroup title="Confirmations">
        {(Object.keys(confirmations) as Confirmation[]).map((confirmation) => (
          <ConfirmationSetting key={confirmation} confirmation={confirmation} />
        ))}
      </SettingsGroup>
    </SettingsPageBody>
  );
}

function ConfirmationSetting({ confirmation }: { confirmation: Confirmation }) {
  const asks = useAsksFirst(confirmation);
  return (
    <SettingsRow
      {...confirmations[confirmation]}
      control={(id) => (
        <Switch
          aria-labelledby={id}
          checked={asks}
          onCheckedChange={(checked) => setAsksFirst(confirmation, checked)}
        />
      )}
    />
  );
}
