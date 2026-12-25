import { useSavedSetting } from "../saved-settings";
import { Switch } from "../ui/Switch";
import { SettingsRow } from "./SettingsGroup";

export function SameEverywhereSetting() {
  const [on, setOn] = useSavedSetting("sameEverywhere");
  return (
    <SettingsRow
      name="Same settings on all my devices"
      description="Conversation display, sizes, the microphone and notifications stay on this device"
      control={(id) => <Switch aria-labelledby={id} checked={on} onCheckedChange={setOn} />}
    />
  );
}
