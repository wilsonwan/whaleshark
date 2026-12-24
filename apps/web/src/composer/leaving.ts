import { useEffect, useEffectEvent } from "react";

/** Calls `leave` when the component goes away, also because the page does. */
export function useLeaving(leave: () => void) {
  const left = useEffectEvent(leave);
  useEffect(() => {
    const hide = () => left();
    window.addEventListener("pagehide", hide);
    return () => {
      window.removeEventListener("pagehide", hide);
      left();
    };
  }, []);
}
