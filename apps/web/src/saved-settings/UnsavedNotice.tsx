import { useEffect, useState } from "react";
import { ownKept } from "./kept";

export function UnsavedNotice() {
  const [unsaved, setUnsaved] = useState(ownKept.hasUnsaved);
  useEffect(() => {
    const update = () => setUnsaved(ownKept.hasUnsaved());
    update();
    return ownKept.onChange(update);
  }, []);
  useEffect(() => {
    if (!unsaved) return;
    function retry() {
      ownKept.retryUnsaved();
      setUnsaved(ownKept.hasUnsaved());
    }
    const timer = window.setInterval(retry, 5000);
    window.addEventListener("pagehide", retry);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("pagehide", retry);
    };
  }, [unsaved]);
  return unsaved ? (
    <p role="alert" className="sheet mb-2 shrink-0 bg-sheet px-4 py-2 text-small text-error">
      Some settings couldn’t be saved on this device. They’ll last only until you close this window.
      We’ll keep trying.
    </p>
  ) : null;
}
