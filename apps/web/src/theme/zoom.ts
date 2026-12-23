import { savedSettings } from "@whaleshark/protocol";
import type { DesktopZoom } from "../desktop";
import { readSavedSetting, storedSetting, writeSavedSetting } from "../saved-settings";
import { clamp } from "../ui/size";

const allSteps = [50, 67, 75, 80, 90, 100, 110, 125, 150, 175, 200] as const;
/** What the page can do by itself. It scales text and spacing, and not where columns fold. */
const pageSteps = allSteps.filter((step) => step >= 80 && step <= 125);

let zoomed: DesktopZoom | undefined;

/** Whether the desktop window zooms. In a plain browser the page scales itself. */
export const windowZooms = () => zoomed !== undefined;

export const zoomSteps = (): readonly number[] => (zoomed ? allSteps : pageSteps);

/** The next step from a zoom that may lie between two, or undefined at the end. */
export function nextZoom(zoom: number, by: -1 | 1) {
  const steps = zoomSteps();
  return by === 1 ? steps.find((step) => step > zoom) : steps.findLast((step) => step < zoom);
}

const same = (factor: number, zoom: number) => Math.abs(factor * 100 - zoom) < 0.5;

export function zoomWindow(zoom: number) {
  if (zoomed && !same(zoomed.get(), zoom)) zoomed.set(zoom / 100);
}

/**
 * Keeps the setting and the window's zoom the same. The window also zooms by keys that the page
 * does not see: each such change counts as one step of the setting. A zoom from before the setting
 * was a number is added to it once.
 */
export function followWindowZoom(window: DesktopZoom | undefined): () => void {
  zoomed = window;
  if (!window) return () => {};
  if (typeof storedSetting("interfaceSize") !== "number") {
    const { min, max } = savedSettings.interfaceSize;
    const zoom = Math.round(readSavedSetting("interfaceSize") * window.get());
    writeSavedSetting("interfaceSize", clamp(zoom, min, max));
  }
  let density = globalThis.devicePixelRatio;
  const follow = () => {
    if (globalThis.devicePixelRatio === density) return;
    density = globalThis.devicePixelRatio;
    const zoom = readSavedSetting("interfaceSize");
    const factor = window.get();
    if (same(factor, zoom)) return;
    const next = same(factor, 100) ? 100 : (nextZoom(zoom, factor * 100 > zoom ? 1 : -1) ?? zoom);
    if (next === zoom) zoomWindow(zoom);
    else writeSavedSetting("interfaceSize", next);
  };
  globalThis.addEventListener("resize", follow);
  return () => {
    zoomed = undefined;
    globalThis.removeEventListener("resize", follow);
  };
}
