import { useSavedSetting } from "../saved-settings/store";
import { Monitor, Moon, Sun } from "lucide-react";
import {
  codeFontLabels,
  codeFonts,
  fontPresetLabels,
  fontPresets,
  modeLabels,
  modes,
  textSizeLabels,
  textSizePercent,
  textSizes,
  uiScaleLabels,
  uiScales,
  type UiScale,
} from "../theme/appearance";
import { SegmentedControl } from "../ui/SegmentedControl";
import { Switch } from "../ui/Switch";
import { confirmations, type Confirmation } from "./confirmations";
import { Select } from "../ui/SearchSelect";
import { SidebarEntriesSetting } from "./SidebarEntriesSetting";
import { SettingsGroup, SettingsPageBody, SettingsRow } from "./SettingsGroup";

const groupingItems = [
  { value: "none", label: "None" },
  { value: "project", label: "Project" },
  { value: "machine", label: "Connection" },
] as const;

const rowIconItems = [
  { value: "project", label: "Project" },
  { value: "agent", label: "Agent" },
] as const;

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
  const [theme, setTheme] = useSavedSetting("theme");
  const [font, setFont] = useSavedSetting("font");
  const [scale, setScale] = useSavedSetting("interfaceSize");
  const [messageSize, setMessageSize] = useSavedSetting("messageTextSize");
  const [codeSize, setCodeSize] = useSavedSetting("codeTextSize");
  const [codeFont, setCodeFont] = useSavedSetting("codeFont");
  const [grouping, setGrouping] = useSavedSetting("sidebar.grouping");
  const [rowIcon, setRowIcon] = useSavedSetting("sidebar.icon");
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
              value={theme}
              onValueChange={setTheme}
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
              value={font}
              onValueChange={setFont}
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
              value={scale}
              onValueChange={setScale}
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
              value={messageSize}
              onValueChange={setMessageSize}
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
              value={codeSize}
              onValueChange={setCodeSize}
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
              value={codeFont}
              onValueChange={setCodeFont}
            />
          )}
        />
      </SettingsGroup>
      <SettingsGroup title="Sidebar">
        <SidebarEntriesSetting />
        <SettingsRow
          name="Group sessions by"
          description="Organise the sidebar below pinned sessions."
          control={(id) => (
            <Select
              aria-labelledby={id}
              className="w-56"
              items={groupingItems}
              value={grouping}
              onValueChange={setGrouping}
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
  const [asks, setAsks] = useSavedSetting(`ask.${confirmation}`);
  return (
    <SettingsRow
      {...confirmations[confirmation]}
      control={(id) => <Switch aria-labelledby={id} checked={asks} onCheckedChange={setAsks} />}
    />
  );
}
