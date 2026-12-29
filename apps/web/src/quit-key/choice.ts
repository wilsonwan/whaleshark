import { useEffect } from "react";
import type { DesktopQuitKey } from "../desktop";
import { useSavedSetting } from "../saved-settings";

/** Tells the desktop app how Ctrl+Q quits, now and after each change. */
export function useQuitKeyChoice(quitKey: DesktopQuitKey | undefined) {
  const [choice] = useSavedSetting("window.quitKey");
  useEffect(() => quitKey?.set(choice), [quitKey, choice]);
}
