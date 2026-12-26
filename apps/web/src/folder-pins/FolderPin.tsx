import { maxSavedSettingValueBytes, savedSettings } from "@whaleshark/protocol";
import { useSavedSetting } from "../saved-settings";
import { MenuItem } from "../ui/Menu";

export function FolderPin({ pinKeys }: { pinKeys: string[] | undefined }) {
  const [pins, setPins] = useSavedSetting("sidebar.pinnedFolders");
  if (!pinKeys) return null;
  const key = pinKeys[0]!;
  const pinned = pins.includes(key);
  const next = pinned ? pins.filter((pin) => !pinKeys.includes(pin)) : [...pins, key];
  const full =
    !pinned &&
    (!savedSettings["sidebar.pinnedFolders"].read(next) ||
      new TextEncoder().encode(JSON.stringify(next)).length > maxSavedSettingValueBytes);
  return (
    <MenuItem disabled={full} onClick={() => setPins(next)}>
      {pinned ? "Unpin" : "Pin"}
    </MenuItem>
  );
}
