import { allowPortForwardStreams } from "./machine-settings";
import { useTargets } from "./scope";
import { SwitchSetting } from "./SettingRows";

export function ForwardSetting() {
  const targets = useTargets(false);
  const where = targets.length === 1 ? targets[0]!.name : "these computers";
  return (
    <SwitchSetting
      setting={allowPortForwardStreams}
      name="Allow port forwarding"
      description={`Lets the browser in Whaleshark open pages that programs on ${where} serve. When you turn this off, pages that are open from there stop working.`}
    />
  );
}
