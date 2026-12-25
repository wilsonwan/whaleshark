import { randomBytes } from "node:crypto";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  emulatorSettingsSchema,
  type EmulatorSettings,
  type EmulatorSize,
} from "@whaleshark/protocol";
import { readAvds, type Avd } from "./android-avds.ts";
import type { SystemImage } from "./android-images.ts";
import { DeviceRefused } from "./platform.ts";

const gigabyte = 1024 ** 3;
const settingsFile = "whaleshark.json";
/** A new emulator takes 1 GB at once, and up to 8 GB when it is full. */
export const neededDisk = 8 * gigabyte;
/** From this much on, a computer has memory to spare for a device of 3 GB. */
const largeMemory = 15 * gigabyte;

const fold = {
  "hw.sensor.hinge": "yes",
  "hw.sensor.hinge.count": 1,
  "hw.sensor.hinge.type": 1,
  "hw.sensor.hinge.sub_type": 1,
  "hw.sensor.hinge.ranges": "0-180",
  "hw.sensor.hinge.defaults": 180,
  "hw.sensor.hinge.areas": "920-0-0-2208",
  "hw.sensor.posture_list": "1,2,3",
  "hw.sensor.hinge_angles_posture_definitions": "0-30,30-150,150-180",
};
/** The screens in pixels and in dots per inch, as common devices have them. */
const screens: Record<EmulatorSize, { title: string; screen: number[]; more?: object }> = {
  small: { title: "Small phone", screen: [720, 1480, 320] },
  phone: { title: "Phone", screen: [1080, 2400, 420] },
  foldable: { title: "Foldable", screen: [1840, 2208, 420], more: fold },
  tablet: { title: "Tablet", screen: [1600, 2560, 320] },
};

const ini = (values: object) =>
  Object.entries(values)
    .map(([key, value]) => `${key}=${value}\n`)
    .join("");

/** The emulators that this server made. They have a folder of their own, apart from the person's. */
export class OwnAvds {
  readonly #folder: string;
  readonly #memory: number;
  readonly #freeDisk: (folder: string) => Promise<number>;

  constructor(folder: string, memory: number, freeDisk: (folder: string) => Promise<number>) {
    this.#folder = folder;
    this.#memory = memory;
    this.#freeDisk = freeDisk;
  }

  async read(): Promise<Avd[]> {
    const avds = await readAvds(this.#folder);
    const found = await Promise.all(
      avds
        .map(async (avd) => {
          const text = await readFile(join(this.#files(avd.name), settingsFile), "utf8");
          return { ...avd, settings: emulatorSettingsSchema.parse(JSON.parse(text)) };
        })
        .map((avd) => avd.catch(() => undefined)),
    );
    return found.filter((avd) => avd !== undefined);
  }

  /** Resolves with its name. `titles` are those that are taken. */
  async create(
    settings: EmulatorSettings,
    image: SystemImage,
    titles: readonly string[],
  ): Promise<string> {
    const name = `Whaleshark_${randomBytes(4).toString("hex")}`;
    await mkdir(this.#files(name), { recursive: true, mode: 0o700 });
    try {
      if ((await this.#freeDisk(this.#folder)) < neededDisk)
        throw new DeviceRefused("An emulator needs 8 GB of free space on the disk.");
      await this.#write(name, settings, image, titles);
      const pointer = {
        "avd.ini.encoding": "UTF-8",
        path: this.#files(name),
        target: `android-${image.level}`,
      };
      await writeFile(join(this.#folder, `${name}.ini`), ini(pointer));
    } catch (error) {
      await this.delete(name);
      throw error;
    }
    return name;
  }

  /** Another version of Android cannot read what the last one stored, so that is removed. */
  async change(
    { name, title, settings: old }: Avd,
    settings: EmulatorSettings,
    image: SystemImage,
    titles: readonly string[],
  ): Promise<void> {
    if (old?.version !== settings.version)
      for (const file of await readdir(this.#files(name)))
        await rm(join(this.#files(name), file), { recursive: true });
    await this.#write(
      name,
      settings,
      image,
      titles,
      old?.size === settings.size ? title : undefined,
    );
  }

  async delete(name: string): Promise<void> {
    await rm(join(this.#folder, `${name}.ini`), { force: true });
    await rm(this.#files(name), { recursive: true, force: true });
  }

  #files(name: string): string {
    return join(this.#folder, `${name}.avd`);
  }

  async #write(
    name: string,
    settings: EmulatorSettings,
    image: SystemImage,
    titles: readonly string[],
    title = freeTitle(screens[settings.size].title, titles),
  ): Promise<void> {
    const { screen, more } = screens[settings.size];
    const [width, height, density] = screen;
    const memory = settings.memory ?? (this.#memory >= largeMemory ? 3 : 2);
    const config = {
      "avd.ini.encoding": "UTF-8",
      "avd.ini.displayname": title,
      AvdId: name,
      "abi.type": image.abi,
      "disk.dataPartition.size": "6G",
      "hw.cpu.arch": image.abi === "x86_64" ? "x86_64" : "arm64",
      "hw.cpu.ncore": 4,
      "hw.gpu.enabled": "yes",
      "hw.gpu.mode": "auto",
      "hw.keyboard": "yes",
      "hw.mainKeys": "no",
      "hw.lcd.width": width,
      "hw.lcd.height": height,
      "hw.lcd.density": density,
      "hw.ramSize": memory * 1024,
      "hw.sdCard": "no",
      "image.sysdir.1": `${image.path}/`,
      "tag.id": image.tag,
      ...more,
    };
    await writeFile(join(this.#files(name), "config.ini"), ini(config));
    await writeFile(join(this.#files(name), settingsFile), JSON.stringify(settings));
  }
}

function freeTitle(title: string, taken: readonly string[]): string {
  for (let number = 1; ; number++) {
    const next = number === 1 ? title : `${title} ${number}`;
    if (!taken.includes(next)) return next;
  }
}
