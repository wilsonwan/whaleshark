import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { basename, resolve } from "node:path";
import type { Device, DeviceAct, DeviceKey, DeviceList, DevicePlace } from "@whaleshark/protocol";
import type { SessionClock } from "../timeline.ts";
import { installTools, lackingIn, missingTools, type SetupCall } from "./agent-setup.ts";
import { startDevice } from "./agent-starts.ts";
import { DeviceBusy } from "./device-use.ts";
import type { Devices, FilmSink } from "./devices.ts";
import { encodeJpeg, shrink, agentPicture } from "./jpeg.ts";
import {
  DeviceRefused,
  type DeviceAction,
  type DeviceLogWish,
  type DeviceScreen,
  type OpenTarget,
  type ScreenItem,
} from "./platform.ts";
import type { ScreenSize } from "./scrcpy-stream.ts";

const maxReadings = 32;
/** How long after an answer that did not come an emulator may still be ending. */
const crashMs = 2_000;

const posterLength = 1280;
const posterQuality = 80;
const maxAppBytes = 4 * 1024 ** 3;
/** How much of the screen or of a list a swipe crosses. */
const swipeShare = 0.6;

export type Direction = "up" | "down" | "left" | "right";

/** What an agent asks for. A `ref` is the number of an item in its last reading. */
export type AgentAction = { ref?: number | undefined; at?: DevicePlace | undefined } & (
  | { type: "tap" | "hold" }
  | { type: "swipe"; to?: DevicePlace | undefined; direction?: Direction | undefined }
  | { type: "text"; text: string; replaces: boolean }
  | { type: "key"; key: DeviceKey }
  | { type: "rotate" }
);

export interface AgentCall {
  session: string;
  /** The device that the agent named. Without it, the one that it uses or the only one. */
  device?: string | undefined;
}

export interface ActingCall extends AgentCall {
  signal: AbortSignal;
  /**
   * Asks the person where the mode of the session says so, and tells whether it asked. Rejects when
   * they refuse. `item` is what the agent named by its ref.
   */
  approve(device: Device, item?: ScreenItem): Promise<boolean>;
  /** Throws when the agent may not act any more. Called right before it acts. */
  check(): void;
}

interface Reading {
  mark?: string;
  present: () => void;
  items: ScreenItem[];
  touches: number;
  acts: number;
}

/** An item as it was in the reading that the agent took its ref from. */
interface Aim {
  item: ScreenItem;
  reading: Reading;
}

export interface AgentDevicesOptions {
  devices: Devices;
  clock: SessionClock;
  /** Where the agent of a session works. */
  folder(session: string): Promise<string>;
  /** The name of this computer for the person. */
  computer(): string;
}

const acts: Record<AgentAction["type"], DeviceAct> = {
  tap: "tap",
  hold: "hold",
  swipe: "swipe",
  text: "type",
  key: "key",
  rotate: "turn",
};

const middle = ({ from, to }: Pick<ScreenItem, "from" | "to">): DevicePlace => ({
  x: (from.x + to.x) / 2,
  y: (from.y + to.y) / 2,
});
const share = (value: number) => Math.min(1, Math.max(0, value));
const steps: Record<Direction, DevicePlace> = {
  up: { x: 0, y: -1 },
  down: { x: 0, y: 1 },
  left: { x: -1, y: 0 },
  right: { x: 1, y: 0 },
};

function swipeIn(area: Pick<ScreenItem, "from" | "to">, direction: Direction, start?: DevicePlace) {
  const { x, y } = steps[direction];
  const right = x * swipeShare * (area.to.x - area.from.x);
  const down = y * swipeShare * (area.to.y - area.from.y);
  const centre = middle(area);
  const from = start ?? { x: centre.x - right / 2, y: centre.y - down / 2 };
  return { from, to: { x: share(from.x + right), y: share(from.y + down) } };
}

/** The action at the place that `item` has now. */
function actionOn(item: ScreenItem | undefined, wanted: AgentAction): DeviceAction {
  const { ref: _, at, ...action } = wanted;
  const place = item ? middle(item) : at;
  switch (action.type) {
    case "tap":
    case "hold":
      if (!place) throw new DeviceRefused("Give a ref, or x and y.");
      return { type: action.type, ...place };
    case "swipe":
      if (place && action.to) return { type: "swipe", from: place, to: action.to };
      if (!action.direction)
        throw new DeviceRefused("Give a direction, or x and y with to_x and to_y.");
      return {
        type: "swipe",
        ...swipeIn(item ?? { from: { x: 0, y: 0.1 }, to: { x: 1, y: 0.9 } }, action.direction, at),
      };
    case "text":
      return { ...action, at: item?.states.includes("focused") ? undefined : place };
    default:
      return action;
  }
}

/** What the agents of the sessions do with the devices. Every problem is a `DeviceRefused`. */
export class AgentDevices {
  readonly #options: AgentDevicesOptions;
  readonly #readings = new Map<string, Reading>();
  readonly #acts = new Map<string, number>();
  /** The device that each session used last. */
  readonly #last = new Map<string, Device>();

  constructor(options: AgentDevicesOptions) {
    this.#options = options;
  }

  async list(): Promise<DeviceList> {
    this.#options.devices.requireAndroid();
    return this.#options.devices.list();
  }

  get desktops() {
    return this.#options.devices.desktops;
  }

  get computer(): string {
    return this.#options.computer();
  }

  installTools(call: SetupCall): Promise<boolean> {
    return installTools(this.#options.devices, call);
  }

  read(call: AgentCall): Promise<{ device: Device; screen: DeviceScreen }> {
    return this.#look(call, "look", async (device) => {
      const { devices } = this.#options;
      const present = devices.uses.guard(device.id);
      const touches = devices.uses.touches(device.id);
      const done = this.#acts.get(device.id) ?? 0;
      const screen = await devices.platform.read(device.id);
      this.#remember(keyOf(call.session, device.id), {
        mark: device.mark,
        present,
        items: screen.items,
        touches,
        acts: done,
      });
      return { device, screen };
    });
  }

  /** A small JPEG of the screen. */
  picture(call: AgentCall): Promise<{ device: Device; size: ScreenSize; jpeg: Buffer }> {
    return this.#look(call, "look", async (device) => {
      const photo = await this.#options.devices.platform.photo(device.id);
      const { jpeg } = agentPicture(photo, 1024);
      return { device, size: { width: photo.width, height: photo.height }, jpeg };
    });
  }

  /** Begins to film the screen, until `stop`. */
  film(call: AgentCall, sink: FilmSink): Promise<{ device: Device; stop: () => void }> {
    return this.#look(call, "look", async (device) => ({
      device,
      stop: this.#options.devices.film(device.id, sink),
    }));
  }

  /** A JPEG of what a filmed device shows now. */
  async poster(device: string): Promise<Buffer> {
    this.#options.devices.requireAndroid();
    const photo = await this.#options.devices.platform.photo(device);
    return encodeJpeg(shrink(photo, posterLength), posterQuality);
  }

  log(call: AgentCall, wish: DeviceLogWish): Promise<string> {
    return this.#look(call, "log", ({ id }) => this.#options.devices.platform.log(id, wish));
  }

  /** True when a person used the device since the agent last looked. */
  act(call: ActingCall, wanted: AgentAction): Promise<{ wasTouched: boolean }> {
    return this.#with(call, async (device) => {
      const { platform, uses } = this.#options.devices;
      const aim = wanted.ref === undefined ? undefined : this.#aim(call, device, wanted.ref);
      const action = actionOn(aim?.item, wanted);
      const present = uses.guard(device.id);
      const wasAsked = await call.approve(device, aim?.item);
      present();
      return this.#run(call, device.id, acts[wanted.type], async () => {
        const last = this.#readings.get(keyOf(call.session, device.id));
        const found = aim && (await this.#find(device.id, aim, wasAsked));
        const wasTouched = last !== undefined && last.touches !== uses.touches(device.id);
        call.check();
        if (aim) this.#checkReading(device.id, aim.reading);
        await platform.act(device.id, found ? actionOn(found, wanted) : action);
        return { wasTouched };
      });
    });
  }

  async install(call: ActingCall, path: string): Promise<{ device: Device; file: string }> {
    const file = resolve(await this.#options.folder(call.session), path);
    const handle = await open(file, constants.O_RDONLY | constants.O_NONBLOCK).catch(() => {
      throw new DeviceRefused("There is no such file, or it cannot be read.");
    });
    try {
      const info = await handle.stat();
      const start = Buffer.alloc(4);
      if (info.isFile()) await handle.read(start, 0, start.length, 0);
      if (start.toString("latin1", 0, 2) !== "PK" || info.size > maxAppBytes)
        throw new DeviceRefused("Give an .apk file, as the build of an Android app makes it.");
      return await this.#use(call, "install", async (device) => {
        call.check();
        const bytes = handle.createReadStream({ start: 0, end: info.size - 1, autoClose: false });
        const { platform, opens } = this.#options.devices;
        await platform.install(device.id, bytes, info.size, call.signal);
        opens.forget(device.id);
        return { device, file: basename(file) };
      });
    } finally {
      await handle.close();
    }
  }

  open(call: ActingCall, target: OpenTarget): Promise<Device> {
    return this.#use(call, "open", async (device) => {
      call.check();
      const { platform, opens } = this.#options.devices;
      await platform.open(device.id, target);
      opens.forget(device.id, target.app);
      return device;
    });
  }

  async start(call: ActingCall): Promise<Device> {
    this.#options.devices.requireAndroid();
    return startDevice(this.#options.devices, this.#options.clock, call);
  }

  /** Stops an emulator that an agent started. */
  stop(call: ActingCall): Promise<Device> {
    const { starts } = this.#options.devices;
    return this.#with(call, async (device) => {
      if (!starts.isStartedByAgent(device.id))
        throw new DeviceRefused(
          "No agent started this device, so only the person stops it. Leave it as it is.",
        );
      const present = this.#options.devices.uses.guard(device.id);
      await call.approve(device);
      present();
      return this.#run(call, device.id, "stop", async () => {
        call.check();
        await starts.stop(device.id, call.session);
        return device;
      });
    });
  }

  #remember(key: string, reading: Reading): void {
    this.#readings.delete(key);
    this.#readings.set(key, reading);
    for (const old of this.#readings.keys()) {
      if (this.#readings.size <= maxReadings) return;
      this.#readings.delete(old);
    }
  }

  #aim({ session }: AgentCall, { id, mark }: Device, ref: number): Aim {
    const reading = this.#readings.get(keyOf(session, id));
    const item = reading?.items[ref - 1];
    if (!item) throw new DeviceRefused("No item has that ref. Read the screen with device_read.");
    if (reading.mark !== mark) throw new DeviceRefused("This device is not there any more.");
    this.#checkReading(id, reading);
    return { item, reading };
  }

  #checkReading(device: string, { present, touches }: Reading): void {
    present();
    if (touches !== this.#options.devices.uses.touches(device))
      throw new DeviceRefused(
        "The person used the device since you read its screen. Read it again with device_read.",
      );
  }

  /**
   * An action or the time that a person took to answer may have moved an item since the agent read
   * the screen, so it is looked up again.
   */
  async #find(device: string, { item, reading }: Aim, wasAsked: boolean): Promise<ScreenItem> {
    this.#checkReading(device, reading);
    if (!wasAsked && reading.acts === (this.#acts.get(device) ?? 0)) return item;
    const same = (items: ScreenItem[]) => items.filter(({ name }) => name === item.name);
    const before = same(reading.items);
    const now = same((await this.#options.devices.platform.read(device)).items);
    const found = now.length === before.length ? now[before.indexOf(item)] : undefined;
    if (!found)
      throw new DeviceRefused(
        "The screen changed and does not show this item now. Read it again with device_read.",
      );
    return found;
  }

  #look<T>(call: AgentCall, act: DeviceAct, work: (device: Device) => Promise<T>): Promise<T> {
    const { uses, starts } = this.#options.devices;
    return this.#with(call, async (device) => {
      const result = await uses.look(device.id, call.session, act, () => work(device));
      starts.observed(device.id);
      return result;
    });
  }

  #use<T>(call: ActingCall, act: DeviceAct, work: (device: Device) => Promise<T>): Promise<T> {
    return this.#with(call, async (device) => {
      const present = this.#options.devices.uses.guard(device.id);
      await call.approve(device);
      present();
      return this.#run(call, device.id, act, () => work(device));
    });
  }

  #run<T>(
    { session, signal }: ActingCall,
    device: string,
    act: DeviceAct,
    work: () => Promise<T>,
  ): Promise<T> {
    return this.#options.devices.uses.run(device, session, act, signal, async () => {
      try {
        this.#options.devices.requireAndroid();
        return await work();
      } finally {
        this.#acts.set(device, (this.#acts.get(device) ?? 0) + 1);
      }
    });
  }

  async #with<T>(
    { session, device: wanted }: AgentCall,
    work: (device: Device) => Promise<T>,
  ): Promise<T> {
    this.#options.devices.requireAndroid();
    const { list, stop } = this.#options.devices.follow();
    try {
      const known = await list;
      this.#options.devices.requireAndroid();
      const device = choose(known, session, wanted);
      this.#last.set(session, device);
      return await work(device);
    } catch (error) {
      await this.#refuseCrashed(session, wanted, error);
      throw error;
    } finally {
      stop();
    }
  }

  /** Says once that the emulator itself ended, as it looks like a fault of the app. */
  async #refuseCrashed(session: string, wanted: string | undefined, error: unknown): Promise<void> {
    const last = this.#last.get(session);
    if (!last || (wanted !== undefined && wanted !== last.id)) return;
    const isCertain = error instanceof DeviceRefused || error instanceof DeviceBusy;
    const { emulators } = this.#options.devices.platform;
    if (!(await emulators?.hasCrashed(last.id, isCertain ? 0 : crashMs))) return;
    this.#last.delete(session);
    throw new DeviceRefused(
      `${last.name} stopped by itself. That is a fault of the emulator and not of the app. Start it again with device_start, and open the app again.`,
    );
  }
}

const keyOf = (session: string, device: string) => `${session} ${device}`;

function choose(list: DeviceList, session: string, wanted?: string): Device {
  const { tools, devices } = list;
  if (tools === "missing")
    throw new DeviceRefused(
      lackingIn(list) ? missingTools : "This computer has no Android tools, so it has no devices.",
    );
  const named = devices.find(({ id }) => id === wanted);
  if (wanted !== undefined && !named)
    throw new DeviceRefused("No device has that id. See device_list.");
  const own = devices.filter(({ use }) => use?.session === session);
  const ready = devices.filter(({ state }) => state === "ready");
  const running = ready.filter(({ kind }) => kind === "emulator");
  const device =
    named ?? (own.length === 1 ? own[0] : running.length === 1 ? running[0] : undefined);
  if (!device)
    throw new DeviceRefused(
      running.length
        ? "Several devices run. Name one of device_list."
        : ready.length
          ? "Only a real phone of the person is ready. Start an emulator with device_start, or name the phone when the person wants it to be used."
          : "No device is ready. Start an emulator with device_start.",
    );
  if (device.state === "off")
    throw new DeviceRefused(`${device.name} is off. Start it with device_start.`);
  if (device.state === "unauthorized")
    throw new DeviceRefused(
      "The phone does not allow this computer yet. Ask the person to say yes on the phone to “Allow USB debugging?”.",
    );
  if (device.problem === "usb-rules")
    throw new DeviceRefused(
      "The Linux of this computer keeps the phone from Whaleshark. Ask the person to install the USB rules for Android.",
    );
  if (device.state !== "ready")
    throw new DeviceRefused(`${device.name} is not ready yet. Try again in a moment.`);
  return device;
}
