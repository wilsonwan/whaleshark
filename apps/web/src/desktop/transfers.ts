import { maxTransfer, maxUploadTransfer } from "@whaleshark/protocol";
import type { DesktopServer } from "./server";

const numbers = new WeakMap<DesktopServer, number>();

/** A number for a transfer that this page opens. They count down from the largest, as terminals count up. */
export function reserveTransfer(server: DesktopServer): number {
  const transfer = (numbers.get(server) ?? maxTransfer + 1) - 1;
  if (transfer <= maxUploadTransfer) throw new Error("No more transfers in this window.");
  numbers.set(server, transfer);
  return transfer;
}
