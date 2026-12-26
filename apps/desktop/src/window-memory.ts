import type { Rectangle } from "electron";
import { renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { readBounded } from "./bounded-file";
import { readPlace, type WindowPlace, windowPlace } from "./window";

const fileName = "window-place";
const maxBytes = 100;
/** How much of the window's top edge must be on a screen, so that a person can take hold of it. */
const reachable = { width: 120, height: 32 } as const;

export interface RememberedPlace {
  bounds: Pick<Rectangle, "width" | "height"> & Partial<Pick<Rectangle, "x" | "y">>;
  state: WindowPlace["state"];
}

function canBeReached({ x, y, width }: Rectangle, area: Rectangle) {
  const restoredWidth = Math.min(width, area.width);
  const across = Math.min(x + restoredWidth, area.x + area.width) - Math.max(x, area.x);
  return across >= reachable.width && y >= area.y && y + reachable.height <= area.y + area.height;
}

function read(folder: string): WindowPlace | undefined {
  try {
    return readPlace(readBounded(join(folder, fileName), maxBytes));
  } catch {
    return undefined;
  }
}

/** Where the window was when it was last closed, or undefined when that is not known. */
export function rememberedPlace(
  folder: string,
  workAreas: readonly Rectangle[],
): RememberedPlace | undefined {
  const place = read(folder);
  if (!place) return undefined;
  const { x, y, width, height } = place.bounds;
  const area = workAreas.find((candidate) => canBeReached(place.bounds, candidate));
  const largest = area ?? workAreas[0];
  const size = {
    width: Math.min(width, largest?.width ?? width),
    height: Math.min(height, largest?.height ?? height),
  };
  return {
    bounds: area ? { x, y, ...size } : size,
    state: place.state === "maximised" ? "maximised" : "normal",
  };
}

export function rememberPlace(
  folder: string,
  window: Parameters<typeof windowPlace>[0],
  log: (line: string) => void,
) {
  const path = join(folder, fileName);
  const made = `${path}.${process.pid}`;
  try {
    writeFileSync(made, windowPlace(window));
    renameSync(made, path);
  } catch (error) {
    log(`Could not keep the place of the window: ${String(error)}`);
  }
}
