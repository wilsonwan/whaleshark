import type { Device, DeviceList } from "@whaleshark/protocol";
import type { SessionClock } from "../timeline.ts";
import type { ActingCall } from "./agent-devices.ts";
import { lackingIn, missingTools } from "./agent-setup.ts";
import type { Devices } from "./devices.ts";
import { DeviceRefused } from "./platform.ts";

const roomMs = 60_000;
/** Without a graphics card a first start takes minutes. */
const readyMs = 3 * 60_000;

/** The wait for room ended. `waitsFor` is what has to stop first. */
export class NoRoom extends Error {
  readonly device: Device;
  readonly waitsFor: Device | undefined;

  constructor(device: Device, waitsFor: Device | undefined) {
    super("There is no room for the emulator");
    this.device = device;
    this.waitsFor = waitsFor;
  }
}

/** The answer of `work`, or undefined when that takes too long. Rejects when the signal fires. */
async function within<T>(
  clock: SessionClock,
  ms: number,
  signal: AbortSignal,
  work: Promise<T>,
): Promise<T | undefined> {
  signal.throwIfAborted();
  let timer: unknown;
  let abort = () => {};
  const ended = new Promise<undefined>((resolve, reject) => {
    timer = clock.setTimeout(() => resolve(undefined), ms);
    abort = () => reject(signal.reason as Error);
    signal.addEventListener("abort", abort, { once: true });
  });
  try {
    return await Promise.race([work, ended]);
  } finally {
    clock.clearTimeout(timer);
    signal.removeEventListener("abort", abort);
  }
}

function chooseStart(list: DeviceList, wanted?: string): Device {
  const { tools, devices, emulators } = list;
  if (lackingIn(list)?.for === "emulators") throw new DeviceRefused(missingTools);
  if (tools !== "ready" || !emulators)
    throw new DeviceRefused("This computer has no Android emulators.");
  if (emulators.problem)
    throw new DeviceRefused(
      "This computer cannot run emulators yet. The person sees in the app under Device what to do.",
    );
  const all = devices.filter(({ kind }) => kind === "emulator");
  const named = all.find(({ id }) => id === wanted);
  if (named) return named;
  if (wanted !== undefined) throw new DeviceRefused("No emulator has that id. See device_list.");
  const running = all.filter(({ state }) => state !== "off");
  const only = running.length ? running : all;
  if (only.length > 1)
    throw new DeviceRefused("There are several emulators. Name one of device_list.");
  if (!only[0]) throw new DeviceRefused("This computer has no emulator. The person makes one.");
  return only[0];
}

/** Resolves with the device once it is ready, or as it is after some minutes. */
export async function startDevice(
  devices: Devices,
  clock: SessionClock,
  call: ActingCall,
): Promise<Device> {
  const { session, signal } = call;
  let changed = (_list: DeviceList) => {};
  const { list, stop } = devices.follow((next) => changed(next));
  try {
    const wanted = chooseStart(await list, call.device);
    if (wanted.state === "ready") return wanted;
    await call.approve(wanted);
    devices.requireAndroid();
    call.check();
    const id = await startedId(devices, clock, call, wanted);
    return await devices.uses.run(id, session, "start", signal, async () => {
      let last: Device | undefined;
      const isReady = new Promise<Device>((resolve, reject) => {
        changed = ({ devices: found }) => {
          last = found.find((device) => device.id === id);
          if (!last) reject(new DeviceRefused(`${wanted.name} did not start.`));
          else if (last.state === "ready") resolve(last);
        };
      });
      void devices.list().then((now) => changed(now));
      return (await within(clock, readyMs, signal, isReady)) ?? last ?? wanted;
    });
  } finally {
    stop();
  }
}

/** Waits for room, no longer than a minute. */
async function startedId(
  { starts }: Devices,
  clock: SessionClock,
  { session, signal }: ActingCall,
  wanted: Device,
): Promise<string> {
  const { started } = await starts.start(wanted.id, session);
  try {
    const id = await within(clock, roomMs, signal, started);
    if (id !== undefined) return id;
    throw new NoRoom(wanted, starts.blocker(wanted.id));
  } finally {
    starts.giveUp(wanted.id, session);
  }
}
