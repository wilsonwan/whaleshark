import type { Desktop } from "../desktop/desktop";
import { createDictationServerSource } from "./server-source";
import type { DictationSource } from "./source";

export function chooseDictationSource(
  desktop: Desktop,
  mock: () => DictationSource,
): DictationSource {
  return desktop.server ? createDictationServerSource(desktop.server) : mock();
}
