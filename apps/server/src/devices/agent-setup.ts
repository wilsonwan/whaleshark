import type { DeviceList, DeviceSetup, DeviceToolsOffer } from "@whaleshark/protocol";
import type { Devices } from "./devices.ts";
import { DeviceRefused } from "./platform.ts";

export interface SetupCall {
  signal: AbortSignal;
  /**
   * Asks the person to accept the terms of the offer. Rejects when the signal fires before they
   * answered.
   */
  ask: (offer: DeviceToolsOffer, kind: DeviceSetup["for"], signal: AbortSignal) => Promise<boolean>;
}

export const missingTools =
  "The Android tools are missing on this computer. device_install_tools asks the person to install them.";

export const installingTools =
  "The Android tools are being installed. device_install_tools waits until they are there.";

/** What the computer lacks. An installation of one more version of Android is none of it. */
export const lackingIn = ({ setup }: DeviceList): DeviceSetup | undefined =>
  setup?.version === undefined ? setup : undefined;

function untilAborted(signal: AbortSignal): Promise<never> {
  return new Promise((_resolve, reject) => {
    const abort = () => reject(signal.reason as Error);
    if (signal.aborted) abort();
    signal.addEventListener("abort", abort, { once: true });
  });
}

/**
 * Installs what the computer lacks, once the person accepts it. Resolves when it is there, with
 * false when the person does not want it now or ends it. The installation goes on when the signal fires.
 */
export async function installTools(devices: Devices, { signal, ask }: SetupCall): Promise<boolean> {
  devices.requireAndroid();
  let changed = (_list: DeviceList) => {};
  const { list, stop } = devices.follow((next) => changed(next));
  try {
    const first = await list;
    const lacking = lackingIn(first);
    if (!lacking) {
      if (first.tools !== "missing") return true;
      throw new DeviceRefused("There are no Android tools for this kind of computer.");
    }
    if (!lacking.progress) {
      const offer = await devices.setup.offer();
      const elsewhere = new AbortController();
      changed = (next) => {
        const now = lackingIn(next);
        if (!now || now.progress) elsewhere.abort();
      };
      const waiting = AbortSignal.any([signal, elsewhere.signal]);
      const isAccepted = await ask(offer, lacking.for, waiting).catch((error: unknown) => {
        if (elsewhere.signal.aborted && !signal.aborted) return undefined;
        throw error;
      });
      if (isAccepted === false) return false;
      devices.requireAndroid();
      if (isAccepted) await devices.setup.install(offer.offer);
    }
    const ended = new Promise<DeviceSetup | undefined>((resolve) => {
      changed = (next) => {
        const now = lackingIn(next);
        if (!now?.progress) resolve(now);
      };
    });
    changed(await devices.list());
    const left = await Promise.race([ended, untilAborted(signal)]);
    if (left?.problem) throw new DeviceRefused(left.problem);
    return !left;
  } finally {
    stop();
  }
}
