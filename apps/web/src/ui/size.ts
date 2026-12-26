/** How far a resize handle moves for one arrow key. */
export const handleStep = 16;

export function columnWidth(width: number, initial: number, limit: number, windowWidth: number) {
  if (width !== initial) return width;
  return initial + clamp(Math.round((windowWidth - 1920) / 8), 0, limit - initial);
}

/** The original default is reserved for automatic sizing, including after a double click. */
export function manualWidth(next: number, initial: number, windowWidth: number) {
  const width = Math.round(next);
  return width === initial && windowWidth > 1920 ? width - 1 : width;
}

export function clamp(value: number, min: number, max: number) {
  return Math.min(Math.max(value, min), Math.max(min, max));
}
