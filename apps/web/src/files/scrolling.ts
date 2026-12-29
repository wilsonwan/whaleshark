/** Browsers cap how high an element can be, near 17 million device pixels in the strictest one. */
export const maxBoxHeight = 8_000_000;
/** So near an end, a pixel of the box is a pixel of the file, so that each end can be reached. */
const nearEnd = 20_000;

export interface Extent {
  /** The height of all lines. */
  full: number;
  /** How much of it is in sight. */
  view: number;
}
interface Place {
  /** The position in the full height. */
  scroll: number;
  /** The position of the box, which is lower than the full height allows in a very long file. */
  top: number;
}

export const boxHeight = ({ full }: Extent) => Math.min(full, maxBoxHeight);

function convert(position: number, from: number, to: number) {
  if (position <= nearEnd) return Math.max(0, position);
  if (position >= from - nearEnd) return Math.max(0, to - Math.max(0, from - position));
  return nearEnd + ((position - nearEnd) * (to - 2 * nearEnd)) / (from - 2 * nearEnd);
}

/** Where the box is scrolled to, to show a position of the file. */
export function placeOf(scroll: number, extent: Extent): Place {
  if (extent.full <= maxBoxHeight) return { scroll, top: scroll };
  const last = extent.full - extent.view;
  const shown = Math.min(Math.max(0, scroll), last);
  const top = convert(shown, last, maxBoxHeight - extent.view);
  return { scroll: shown, top: shown + Math.round(top - shown) };
}

/**
 * Where the file is after the box went to `top`. A short way, as with the wheel or a key, is as long
 * in the file. A longer way comes from the scrollbar, whose one pixel is many lines.
 */
export function placeAfter(
  before: Place,
  top: number,
  extent: Extent,
  pixelRatio: number = 1,
): Place {
  if (extent.full <= maxBoxHeight) return { scroll: top, top };
  const last = extent.full - extent.view;
  const oneBarPixel = maxBoxHeight / (extent.view * pixelRatio);
  const way = top - before.top;
  const scroll =
    Math.abs(way) <= Math.max(extent.view, oneBarPixel * 0.9)
      ? before.scroll + way
      : convert(top, maxBoxHeight - extent.view, last);
  return { scroll: Math.min(Math.max(0, scroll), last), top };
}

/** Whether the box is about to end where the file goes on. */
export function endsEarly({ scroll, top }: Place, { full, view }: Extent) {
  if (full <= maxBoxHeight) return false;
  const below = maxBoxHeight - view - top;
  return (
    (top < nearEnd / 2 && scroll - top > 1) ||
    (below < nearEnd / 2 && full - view - scroll - below > 1)
  );
}
