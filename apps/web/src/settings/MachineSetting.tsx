import {
  defaultPermissionMode,
  defaultProjectTrust,
  modeItems,
  trustItems,
} from "./machine-settings";
import { SelectSetting } from "./SettingRows";

export function DefaultPermissionMode() {
  return (
    <SelectSetting
      setting={defaultPermissionMode}
      name="Default permission mode"
      description="New sessions start in this mode, or in the nearest mode their agent offers."
      items={modeItems}
    />
  );
}

export function DefaultProjectTrust() {
  return (
    <SelectSetting
      setting={defaultProjectTrust}
      name="Default project trust"
      description="What a newly added project starts with."
      items={trustItems}
    />
  );
}
