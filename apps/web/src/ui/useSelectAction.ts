import { useCallback, useEffect, useRef, useState } from "react";

/**
  Runs the action a Select starts, which disables the Select while it runs. `wrapper` goes on
  the element around the Select: when the action ends and focus was lost to the disabling,
  focus returns to the Select. Without a Select, it returns to the control that started the
  action, or to `fallback` when that control has gone or is closing.
*/
export function useSelectAction(fallback?: () => HTMLElement | null) {
  const [busy, setBusy] = useState(false);
  const wrapper = useRef<HTMLDivElement>(null);
  const refocus = useRef(false);
  const starter = useRef<Element | null>(null);
  const latestFallback = useRef(fallback);
  useEffect(() => {
    latestFallback.current = fallback;
  });
  useEffect(() => {
    if (busy || !refocus.current) return;
    refocus.current = false;
    // The Select leaves its disabled state a moment after the render that enables it.
    const timer = setTimeout(() => {
      const active = document.activeElement;
      if (active && active !== document.body) return;
      if (wrapper.current) {
        wrapper.current.querySelector<HTMLElement>("[role=combobox]")?.focus();
        return;
      }
      const from = starter.current;
      const stays =
        from instanceof HTMLElement && from.isConnected && !from.closest("[data-ending-style]");
      (stays ? from : latestFallback.current?.())?.focus();
    });
    return () => clearTimeout(timer);
  }, [busy]);
  const run = useCallback(async <Result>(action: () => Promise<Result>) => {
    refocus.current = true;
    starter.current = document.activeElement;
    setBusy(true);
    try {
      return await action();
    } finally {
      setBusy(false);
    }
  }, []);
  return { busy, wrapper, run };
}
