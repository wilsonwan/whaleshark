export const seenPlacesKey = "whaleshark.seen-places";
/** The most conversations of which a place is kept. Those changed longest ago go first. */
export const keptSeenPlaces = 500;

function stored(): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(seenPlacesKey) ?? "null");
    return typeof value === "object" && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

/** The number of the newest item that this device showed of a conversation, or null. */
export function seenPlace(conversation: string): number | null {
  const places = stored();
  const seq = Object.hasOwn(places, conversation) ? places[conversation] : undefined;
  return typeof seq === "number" && Number.isSafeInteger(seq) && seq >= 0 ? seq : null;
}

export function keepSeenPlace(conversation: string, seq: number) {
  if (seenPlace(conversation) === seq) return;
  const { [conversation]: _, ...others } = stored();
  const kept = [...Object.entries(others), [conversation, seq]].slice(-keptSeenPlaces);
  try {
    localStorage.setItem(seenPlacesKey, JSON.stringify(Object.fromEntries(kept)));
  } catch {
    return;
  }
}
