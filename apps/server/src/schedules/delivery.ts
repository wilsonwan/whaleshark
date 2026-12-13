import type { PermissionMode } from "@whaleshark/protocol";
import { MethodError } from "../method-error.ts";

export class DeliveryBlockedByMove extends MethodError {
  constructor() {
    super("session_busy", "A move is in progress in this folder.");
  }
}

export const scheduleDelivery = Symbol("schedule");

export interface Scheduled {
  id: string;
  signal: AbortSignal;
  mode?: () => PermissionMode;
  guard?: () => void;
  validateFolder?: () => Promise<string>;
  report?: (scrub: (text: string) => string) => string;
  created: (session: string) => void;
  accepted: () => void;
}

export function scheduled(params: object) {
  const delivery = (params as { [scheduleDelivery]?: Scheduled })[scheduleDelivery];
  if (delivery?.signal.aborted) throw new MethodError("cancelled", "The server is stopping");
  delivery?.guard?.();
  return delivery;
}
