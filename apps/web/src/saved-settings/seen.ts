import { serverOf } from "./first-meeting";
import { splitSettingName, type SavedSettingName } from "@whaleshark/protocol";
import { isDefault, ownKept, sameValue } from "./kept";

const storageKey = "whaleshark.settings-seen";

function read(): Record<string, unknown> {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(storageKey) ?? "{}");
    return typeof stored === "object" && stored !== null ? { ...stored } : {};
  } catch {
    return {};
  }
}

/** Whether another device changed one of the settings since `markSeen`, or ever before it. */
export function changedOnAnotherDevice(names: readonly SavedSettingName[]): boolean {
  const seen = read();
  return namesOf(names).some((name) => {
    const { value, stamp } = ownKept.get(name) ?? {};
    if (!stamp || ownKept.isOwn(stamp)) return false;
    return Object.hasOwn(seen, name) ? !sameValue(seen[name], value) : !isDefault(name, value);
  });
}

/** What `markSeen` noted last beside the settings. */
export function seenBeside(note: string): unknown {
  return read()[`#${note}`];
}

/** Remembers the settings as they are, for `changedOnAnotherDevice`, and notes beside them. */
export function markSeen(names: readonly SavedSettingName[], notes: Record<string, string> = {}) {
  const before = read();
  const after = { ...before };
  for (const name of namesOf(names)) after[name] = ownKept.get(name)?.value;
  for (const [note, value] of Object.entries(notes)) after[`#${note}`] = value;
  if (sameValue(before, after)) return;
  try {
    localStorage.setItem(storageKey, JSON.stringify(after));
  } catch {
    return;
  }
}

const namesOf = (names: readonly SavedSettingName[]) =>
  ownKept.names().filter((name) => names.some((one) => one === splitSettingName(name).setting));

export function chosenOn(
  setting: SavedSettingName,
  nameOf: (computer: string) => string | undefined,
) {
  const stamp = ownKept.get(setting)?.stamp;
  if (!stamp || ownKept.isOwn(stamp)) return undefined;
  const computer = serverOf(stamp.by);
  return (computer && nameOf(computer)) ?? "another device";
}
