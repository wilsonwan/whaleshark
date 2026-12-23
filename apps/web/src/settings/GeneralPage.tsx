import { useSavedSetting } from "../saved-settings";
import { codeFontLabels, codeFonts, fontPresetLabels, fontPresets, modeLabels } from "../theme";
import { Select } from "../ui/SearchSelect";
import { SegmentedControl } from "../ui/SegmentedControl";
import { Switch } from "../ui/Switch";
import { confirmations, type Confirmation } from "./confirmations";
import { SettingsGroup, SettingsPageBody, SettingsRow } from "./SettingsGroup";
import { PixelSetting, ZoomSetting } from "./SizeSettings";
import { SidebarEntriesSetting } from "./SidebarEntriesSetting";

const modeOptions = (["light", "dark", "system"] as const).map((mode) => ({
  value: mode,
  label: modeLabels[mode],
}));
const fontItems = fontPresets.map((font) => ({ value: font, label: fontPresetLabels[font] }));
const codeFontItems = codeFonts.map((font) => ({ value: font, label: codeFontLabels[font] }));

export function GeneralPage() {
  const [theme, setTheme] = useSavedSetting("theme");
  const [font, setFont] = useSavedSetting("font");
  const [codeFont, setCodeFont] = useSavedSetting("codeFont");
  return (
    <SettingsPageBody>
      <SettingsGroup title="Look">
        <SettingsRow
          name="Colours"
          description="System follows this computer"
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
          description="For the interface, and for code unless you choose another"
          control={(id) => (
            <Select
              aria-labelledby={id}
              className="w-auto"
              items={fontItems}
              value={font}
              onValueChange={setFont}
            />
          )}
        />
        <SettingsRow
          name="Code font"
          control={(id) => (
            <Select
              aria-labelledby={id}
              className="w-auto"
              items={codeFontItems}
              value={codeFont}
              onValueChange={setCodeFont}
            />
          )}
        />
        <ZoomSetting description="Only on this computer" />
        <PixelSetting setting="messageTextSize" name="Message size" />
        <PixelSetting setting="codeTextSize" name="Code size" />
      </SettingsGroup>
      <SettingsGroup title="Sidebar">
        <SidebarEntriesSetting />
      </SettingsGroup>
      <SettingsGroup title="Your devices">
        <SameEverywhereSetting />
      </SettingsGroup>
      <SettingsGroup title="Ask first">
        {(Object.keys(confirmations) as Confirmation[]).map((confirmation) => (
          <ConfirmationSetting key={confirmation} confirmation={confirmation} />
        ))}
      </SettingsGroup>
    </SettingsPageBody>
  );
}

export function SameEverywhereSetting() {
  const [on, setOn] = useSavedSetting("sameEverywhere");
  return (
    <SettingsRow
      name="Same settings on all my devices"
      description="Sizes, the microphone and notifications stay as they are on this device"
      control={(id) => <Switch aria-labelledby={id} checked={on} onCheckedChange={setOn} />}
    />
  );
}

function ConfirmationSetting({ confirmation }: { confirmation: Confirmation }) {
  const [asks, setAsks] = useSavedSetting(`ask.${confirmation}`);
  const { name, description } = confirmations[confirmation];
  return (
    <SettingsRow
      name={name}
      description={description}
      control={(id) => <Switch aria-labelledby={id} checked={asks} onCheckedChange={setAsks} />}
    />
  );
}
