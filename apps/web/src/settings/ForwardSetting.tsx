import { windowsNotice } from "../browser/desktop";
import { useDesktop } from "../connection";
import { localMachine } from "../desktop";
import { allowPortForwardStreams } from "./machine-settings";
import { useTargets } from "./scope";
import { SwitchSetting } from "./SettingRows";

export function ForwardSetting() {
  const { linux } = useDesktop();
  const targets = useTargets(false);
  const here = !!linux && targets.every(({ machine }) => machine === localMachine);
  return (
    <SwitchSetting
      setting={allowPortForwardStreams}
      name="Allow port forwarding from Windows"
      description={
        here
          ? "Lets the browser in Whaleshark open the pages that programs in Linux serve on this computer."
          : `${windowsNotice} Switching this off ends these streams for all clients.`
      }
    />
  );
}
