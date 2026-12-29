import { type Desktop, startupDesktop } from "../desktop";

let isInApp = startupDesktop.platform !== undefined;

export const isInDesktopApp = () => isInApp;

export function setInDesktopApp({ platform }: Desktop) {
  isInApp = platform !== undefined;
}
