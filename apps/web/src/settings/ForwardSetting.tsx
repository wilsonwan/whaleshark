import { windowsNotice } from "../browser/desktop";
import { allowPortForwardStreams } from "./machine-settings";
import { SwitchSetting } from "./SettingRows";

export function ForwardSetting() {
  return (
    <SwitchSetting
      setting={allowPortForwardStreams}
      name="Allow port forwarding from Windows"
      description={`${windowsNotice} Switching this off ends these streams for all clients.`}
    />
  );
}
