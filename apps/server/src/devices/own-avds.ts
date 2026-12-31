import { folderMode } from "../private-files.ts";
import { randomBytes } from "node:crypto";
import { link, mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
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
    await mkdir(this.#files(name), { recursive: true, mode: folderMode(this.#files(name)) });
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
    avd: Avd,
    settings: EmulatorSettings,
    image: SystemImage,
    titles: readonly string[],
  ): Promise<void> {
    await this.#write(avd.name, settings, image, titles, avd);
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
    previous?: Avd,
  ): Promise<void> {
    const title =
      previous?.settings?.size === settings.size
        ? previous.title
        : freeTitle(screens[settings.size].title, titles);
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
    const folder = this.#files(name);
    const pending = await mkdtemp(join(this.#folder, ".settings-"));
    const current = join(folder, "config.ini");
    const backup = join(pending, "previous.ini");
    try {
      await writeFile(join(pending, "config.ini"), ini(config));
      await writeFile(join(pending, settingsFile), JSON.stringify(settings));
      if (previous && previous.settings?.version !== settings.version) {
        const old = pending + "-old";
        await rename(folder, old);
        try {
          await rename(pending, folder);
        } catch (error) {
          await rename(old, folder);
          throw error;
        }
        await rm(old, { recursive: true });
        return;
      }
      if (previous) await link(current, backup);
      await rename(join(pending, "config.ini"), current);
      try {
        await rename(join(pending, settingsFile), join(folder, settingsFile));
      } catch (error) {
        if (previous) await rename(backup, current);
        throw error;
      }
    } finally {
      await rm(pending, { recursive: true, force: true });
    }
  }
}

function freeTitle(title: string, taken: readonly string[]): string {
  for (let number = 1; ; number++) {
    const next = number === 1 ? title : `${title} ${number}`;
    if (!taken.includes(next)) return next;
  }
}
