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
      name="Permissions"
      description="What a new session may do without asking"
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
