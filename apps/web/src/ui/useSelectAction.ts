import { useCallback, useEffect, useRef, useState } from "react";
import type { Outcome } from "../sessions/project-actions";

/**
  Runs the action a Select starts, which disables the Select while it runs. `wrapper` goes on
  the element around the Select: when the action ends and focus was lost to the disabling,
  focus returns to the Select.
*/
export function useSelectAction() {
  const [busy, setBusy] = useState(false);
  const wrapper = useRef<HTMLDivElement>(null);
  const refocus = useRef(false);
  useEffect(() => {
    if (busy || !refocus.current) return;
    refocus.current = false;
    // The Select leaves its disabled state a moment after the render that enables it.
    const timer = setTimeout(() => {
      const active = document.activeElement;
      if (active && active !== document.body) return;
      wrapper.current?.querySelector<HTMLElement>("[role=combobox]")?.focus();
    });
    return () => clearTimeout(timer);
  }, [busy]);
  const run = useCallback(async (action: () => Promise<Outcome<void>>) => {
    refocus.current = true;
    setBusy(true);
    try {
      return await action();
    } finally {
      setBusy(false);
    }
  }, []);
  return { busy, wrapper, run };
}
