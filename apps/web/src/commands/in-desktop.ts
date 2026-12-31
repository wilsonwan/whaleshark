import { type Desktop, startupDesktop } from "../desktop";

let localPlatform = startupDesktop.platform;

export const isInDesktopApp = () => localPlatform !== undefined;

export const onMac = () =>
  localPlatform ? localPlatform === "macos" : /Mac/.test(globalThis.navigator?.platform ?? "");

export function setInDesktopApp({ platform }: Desktop) {
  localPlatform = platform;
}
