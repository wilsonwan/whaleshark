import { WifiOff } from "lucide-react";

export function WaitingForConnection() {
  return (
    <p role="status" className="flex items-center gap-2 text-small text-muted">
      <WifiOff aria-hidden className="size-4 shrink-0" />
      Waiting for connection
    </p>
  );
}
