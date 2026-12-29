import { useEffectEvent, useLayoutEffect } from "react";
import { paletteInvoker } from "./overlays";

type Target = () => HTMLElement | null;

let bringBack: (() => Target | null) | null = null;
let settled: Target = () => null;

/** The chosen tab of the side pane, or the first entry of its list. */
export const chosenTab: Target = () =>
  document.querySelector<HTMLElement>(
    '[data-region="tools"] :is([aria-label="Tool tabs"] [aria-selected="true"], [data-tab-list] button)',
  );

/**
  Says how the last closed tab of the session shown comes back. `reopen` returns where the focus
  belongs then, or null when no closed tab was left.
*/
export function useReopener(reopen: () => Target | null) {
  const latest = useEffectEvent(reopen);
  useLayoutEffect(() => {
    const own = () => latest();
    bringBack = own;
    return () => {
      if (bringBack === own) bringBack = null;
    };
  }, []);
}

export function reopenTab() {
  const before = paletteInvoker();
  settled = bringBack?.() ?? (() => before);
}

/** Where the focus belongs after `reopenTab`: in the tab, or where it was when none came back. */
export const reopenedFocus: Target = () => settled();
