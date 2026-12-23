import { useSyncExternalStore } from "react";
import { Button } from "../ui/Button";
import { ownSync } from "./sync";

const { joined } = ownSync;

/** Says once that settings chosen on this device changed when it met the person's others. */
export function JoinedNotice() {
  if (!useSyncExternalStore(joined.subscribe, joined.isToTell, joined.isToTell)) return null;
  return (
    <section
      aria-label="Your settings"
      className="mx-2 mb-2 flex flex-col gap-2 rounded-card bg-fill p-3 text-small"
    >
      <p role="status">
        <span className="font-medium text-primary">
          Your settings are now the same on all your devices.
        </span>{" "}
        Some that you chose here changed. Undo brings them back and keeps this device apart.
      </p>
      <div className="flex flex-wrap gap-1.5">
        <Button onClick={joined.dismiss}>Got it</Button>
        <Button onClick={joined.undo}>Undo</Button>
      </div>
    </section>
  );
}
