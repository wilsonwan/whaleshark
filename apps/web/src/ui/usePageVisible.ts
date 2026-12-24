import { useCallback, useContext, useSyncExternalStore } from "react";
import { OwnWindowBody } from "./own-window-body";

/** False while the window that holds the component is hidden, as when it is minimised. */
export function usePageVisible(): boolean {
  const page = useContext(OwnWindowBody)?.ownerDocument ?? document;
  const subscribe = useCallback(
    (listener: () => void) => {
      page.addEventListener("visibilitychange", listener);
      return () => page.removeEventListener("visibilitychange", listener);
    },
    [page],
  );
  return useSyncExternalStore(subscribe, () => page.visibilityState !== "hidden");
}
