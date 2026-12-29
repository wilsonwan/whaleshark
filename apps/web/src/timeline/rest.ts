import type { TimelineItem } from "./model";

/**
 * Reads up to which `seq` the conversation belongs to turns that have ended, each time it changes:
 * a turn that ended well has no item for that. It is -1 when that is not known.
 */
export function createRestReader() {
  let rested = -1;
  return (
    items: readonly TimelineItem[],
    { isActive, hasNewer }: { isActive: boolean; hasNewer: boolean },
  ) => {
    if (hasNewer) return -1;
    // A turn that begins is known before its first item is here.
    if (!isActive) rested = items.at(-1)?.seq ?? -1;
    return rested;
  };
}
