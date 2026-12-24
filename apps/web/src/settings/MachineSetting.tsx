import {
  defaultPermissionMode,
  defaultProjectTrust,
  modeItems,
  trustItems,
} from "./machine-settings";
import { SelectSetting } from "./SettingRows";

export function DefaultPermissionMode({
  description = "What a new session may do without asking",
}: {
  description?: string | null;
}) {
  return (
    <SelectSetting
      setting={defaultPermissionMode}
      name="Permissions"
      description={description}
      items={modeItems}
    />
  );
}

export function DefaultProjectTrust() {
  return (
    <SelectSetting
      setting={defaultProjectTrust}
      name="Default project trust"
      description="What a new project starts with"
      items={trustItems}
    />
  );
}
