/** Where a conversation was left that did not show its end. */
export interface KeptPlace {
  /** The message at the top. */
  seq: number;
  /** How far that message lies below the top of the view, in pixels. */
  offset: number;
  /** The newest message at that time. */
  newest: number;
}

const places = new Map<string, KeptPlace>();

export const keptPlace = (session: string) => places.get(session);

/** Keeps where a conversation was left, or with null that it showed its end. */
export function keepPlace(session: string, place: KeptPlace | null) {
  if (place) places.set(session, place);
  else places.delete(session);
}

/** For tests: forgets every place, as when the window is opened again. */
export const resetKeptPlaces = () => places.clear();
