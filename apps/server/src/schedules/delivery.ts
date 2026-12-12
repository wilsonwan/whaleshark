import type { PermissionMode } from "@whaleshark/protocol";
import { MethodError } from "../method-error.ts";

export const scheduleDelivery = Symbol("schedule");

export interface Scheduled {
  id: string;
  signal: AbortSignal;
  mode?: () => PermissionMode;
  created: (session: string) => void;
  accepted: () => void;
}

export function scheduled(params: object) {
  const delivery = (params as { [scheduleDelivery]?: Scheduled })[scheduleDelivery];
  if (delivery?.signal.aborted) throw new MethodError("cancelled", "The server is stopping");
  return delivery;
}
