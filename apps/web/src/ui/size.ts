/** How far a resize handle moves for one arrow key. */
export const handleStep = 16;

export function clamp(value: number, min: number, max: number) {
  return Math.min(Math.max(value, min), Math.max(min, max));
}
