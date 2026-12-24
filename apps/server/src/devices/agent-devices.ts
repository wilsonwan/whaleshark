import { open } from "node:fs/promises";
import { basename, resolve } from "node:path";
import type { Device, DeviceAct, DeviceKey, DeviceList, DevicePlace } from "@whaleshark/protocol";
import type { Devices } from "./devices.ts";
import { encodeJpeg, shrink } from "./jpeg.ts";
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
const pictureLength = 1024;
const pictureQuality = 70;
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
  /** Asks the person where the mode of the session says so. Rejects when they refuse. */
  approve(device: Device): Promise<void>;
  /** Throws when the agent may not act any more. Called right before it acts. */
  check(): void;
}

interface Reading {
  items: ScreenItem[];
  touches: number;
  acts: number;
}

export interface AgentDevicesOptions {
  devices: Devices;
  /** Where the agent of a session works. */
  folder(session: string): Promise<string>;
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

/** What the agents of the sessions do with the devices. Every problem is a `DeviceRefused`. */
export class AgentDevices {
  readonly #options: AgentDevicesOptions;
  readonly #readings = new Map<string, Reading>();
  readonly #acts = new Map<string, number>();

  constructor(options: AgentDevicesOptions) {
    this.#options = options;
  }

  list(): Promise<DeviceList> {
    return this.#options.devices.list();
  }

  /** The words for an item of the last reading, for a person who is asked. */
  describe({ session, device }: AgentCall, ref: number): string | undefined {
    const readings = [...this.#readings].filter(([key]) =>
      device ? key === keyOf(session, device) : key.startsWith(keyOf(session, "")),
    );
    const item = readings.at(-1)?.[1].items[ref - 1];
    return item && [item.kind, item.text].filter(Boolean).join(" ");
  }

  read(call: AgentCall): Promise<{ device: Device; screen: DeviceScreen }> {
    return this.#look(call, "look", async (device) => {
      const { devices } = this.#options;
      const touches = devices.uses.touches(device.id);
      const done = this.#acts.get(device.id) ?? 0;
      const screen = await devices.platform.read(device.id);
      this.#remember(keyOf(call.session, device.id), {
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
      const jpeg = encodeJpeg(shrink(photo, pictureLength), pictureQuality);
      return { device, size: { width: photo.width, height: photo.height }, jpeg };
    });
  }

  log(call: AgentCall, wish: DeviceLogWish): Promise<string> {
    return this.#look(call, "log", ({ id }) => this.#options.devices.platform.log(id, wish));
  }

  /** True when a person used the device since the agent last looked. */
  async act(call: ActingCall, action: AgentAction): Promise<{ wasTouched: boolean }> {
    return this.#use(call, acts[action.type], async ({ id }) => {
      const { platform, uses } = this.#options.devices;
      const reading = this.#readings.get(keyOf(call.session, id));
      const wasTouched = reading !== undefined && reading.touches !== uses.touches(id);
      const found = await this.#resolve(id, reading, action);
      call.check();
      await platform.act(id, found);
      return { wasTouched };
    });
  }

  async install(call: ActingCall, path: string): Promise<{ device: Device; file: string }> {
    const file = resolve(await this.#options.folder(call.session), path);
    const handle = await open(file).catch(() => {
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
        await this.#options.devices.platform.install(device.id, bytes, info.size, call.signal);
        return { device, file: basename(file) };
      });
    } finally {
      await handle.close();
    }
  }

  open(call: ActingCall, target: OpenTarget): Promise<Device> {
    return this.#use(call, "open", async (device) => {
      call.check();
      await this.#options.devices.platform.open(device.id, target);
      return device;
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

  async #resolve(
    device: string,
    reading: Reading | undefined,
    { ref, at, ...action }: AgentAction,
  ): Promise<DeviceAction> {
    const item = ref === undefined ? undefined : await this.#find(device, reading, ref);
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
          ...swipeIn(
            item ?? { from: { x: 0, y: 0.1 }, to: { x: 1, y: 0.9 } },
            action.direction,
            at,
          ),
        };
      case "text":
        return { ...action, at: item?.states.includes("focused") ? undefined : place };
      default:
        return action;
    }
  }

  /** An action may have moved an item since the agent read the screen, so it is looked up again. */
  async #find(device: string, reading: Reading | undefined, ref: number): Promise<ScreenItem> {
    const { platform, uses } = this.#options.devices;
    const item = reading?.items[ref - 1];
    if (!item) throw new DeviceRefused("No item has that ref. Read the screen with device_read.");
    if (reading.touches !== uses.touches(device))
      throw new DeviceRefused(
        "The person used the device since you read its screen. Read it again with device_read.",
      );
    if (reading.acts === (this.#acts.get(device) ?? 0)) return item;
    const same = (items: ScreenItem[]) => items.filter(({ name }) => name === item.name);
    const before = same(reading.items);
    const now = same((await platform.read(device)).items);
    const found = now.length === before.length ? now[before.indexOf(item)] : undefined;
    if (!found)
      throw new DeviceRefused(
        "The screen changed and does not show this item now. Read it again with device_read.",
      );
    return found;
  }

  #look<T>(call: AgentCall, act: DeviceAct, work: (device: Device) => Promise<T>): Promise<T> {
    const { uses } = this.#options.devices;
    return this.#with(call, (device) =>
      uses.look(device.id, call.session, act, () => work(device)),
    );
  }

  #use<T>(call: ActingCall, act: DeviceAct, work: (device: Device) => Promise<T>): Promise<T> {
    const { uses } = this.#options.devices;
    return this.#with(call, async (device) => {
      await call.approve(device);
      return uses.run(device.id, call.session, act, call.signal, async () => {
        try {
          return await work(device);
        } finally {
          this.#acts.set(device.id, (this.#acts.get(device.id) ?? 0) + 1);
        }
      });
    });
  }

  async #with<T>(
    { session, device: wanted }: AgentCall,
    work: (device: Device) => Promise<T>,
  ): Promise<T> {
    const { list, stop } = this.#options.devices.follow();
    try {
      return await work(choose(await list, session, wanted));
    } finally {
      stop();
    }
  }
}

const keyOf = (session: string, device: string) => `${session} ${device}`;

function choose({ tools, devices }: DeviceList, session: string, wanted?: string): Device {
  if (tools === "missing")
    throw new DeviceRefused("This computer has no Android tools, so it has no devices.");
  const named = devices.find(({ id }) => id === wanted);
  if (wanted !== undefined && !named)
    throw new DeviceRefused("No device has that id. See device_list.");
  const own = devices.filter(({ use }) => use?.session === session);
  const running = devices.filter(({ state }) => state === "ready");
  const device =
    named ?? (own.length === 1 ? own[0] : running.length === 1 ? running[0] : undefined);
  if (!device)
    throw new DeviceRefused(
      running.length
        ? "Several devices run. Name one of device_list."
        : "No device is ready. An emulator must run, and have started.",
    );
  if (device.state !== "ready")
    throw new DeviceRefused(`${device.name} is not ready yet. Try again in a moment.`);
  return device;
}
