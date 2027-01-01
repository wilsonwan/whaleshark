import { createHash } from "node:crypto";
import type { Device } from "@whaleshark/protocol";
import type { TrackedDevice } from "./adb.ts";
import type { Details } from "./android-details.ts";
import { isOnItsSide, sizeCommand } from "./android-screen.ts";
import type { DeviceNotes } from "./device-notes.ts";
import { DeviceRefused, type PlatformPhones } from "./platform.ts";
import {
  appearanceOf,
  nightCommand,
  nightMode,
  fontCommand,
  fontScaleOf,
  fontSize,
} from "./android-conditions.ts";
import { wakeKey } from "./scrcpy-control.ts";

/** Android's `KEYCODE_UNKNOWN`. For Android it is a sign of life, and apps do nothing with it. */
const noKey = 0;
/** Until the screen shows what is on it. */
const wakeSeconds = 0.7;

const pairedName = /^adb-(.+)-[^-]+\._adb-tls-connect\._tcp\.?$/;
const states: Record<string, Device["state"]> = {
  unauthorized: "unauthorized",
  authorizing: "starting",
  connecting: "starting",
};

export interface ListedPhone {
  device: Device;
  /** Where adb reaches it. */
  serial: string;
}

/** Does not tell the number of the phone itself, as an agent reads the id. */
const idOf = (number: string) =>
  `phone-${createHash("sha256").update(number).digest("hex").slice(0, 10)}`;

/** One for each phone, by cable when adb reaches it in both ways. */
export function describePhones(
  list: readonly TrackedDevice[],
  known: ReadonlyMap<string, Details>,
): ListedPhone[] {
  const found = new Map<string, ListedPhone>();
  const rank = ({ device }: ListedPhone) =>
    (device.state === "ready" ? 2 : 0) + (device.connection === "cable" ? 1 : 0);
  for (const { serial, state, isWireless } of list) {
    const details = known.get(serial);
    if (state === "device" && !details) continue;
    const id = idOf(details?.serial || (pairedName.exec(serial)?.[1] ?? serial));
    const isReady = state === "device" && details?.hasStarted === true;
    const phone: ListedPhone = {
      serial,
      device: {
        id,
        name: details?.name || "Phone",
        kind: "phone",
        platform: "android",
        ...(details?.version && { version: details.version }),
        state: isReady ? "ready" : state === "device" ? "starting" : (states[state] ?? "offline"),
        connection: isWireless ? "wifi" : "cable",
        ...(details?.isTablet && { isTablet: true }),
        ...(state === "no permissions" && { problem: "usb-rules" }),
        ...(details?.mark && { mark: details.mark }),
      },
    };
    const other = found.get(id);
    if (!other || rank(phone) > rank(other)) found.set(id, phone);
  }
  return [...found.values()];
}

const screenState = "dumpsys deviceidle get screen";
const turnsItself = "settings get system accelerometer_rotation";
const turned = "settings get system user_rotation";
const turnTo = (itself: string, sideways: string) =>
  `settings put system user_rotation ${sideways}; settings put system accelerometer_rotation ${itself}`;

export interface AndroidPhonesOptions {
  notes: DeviceNotes;
  /** Gives what a command prints on a phone. */
  run: (phone: string, command: string) => Promise<string>;
}

/** What is different on a phone that a person lives with: it is to stay as they had it. */
export class AndroidPhones implements PlatformPhones {
  readonly #options: AndroidPhonesOptions;
  #turning: Promise<unknown> = Promise.resolve();

  constructor(options: AndroidPhonesOptions) {
    this.#options = options;
  }

  async isOn(phone: string): Promise<boolean> {
    return (await this.#options.run(phone, screenState)).trim() !== "false";
  }

  async keepOn(phone: string): Promise<void> {
    await this.#options.run(
      phone,
      `[ "$(${screenState})" = true ] && input keyevent ${noKey}; true`,
    );
  }

  /** Turns the screen on for an action of an agent. An agent that only looks leaves it off. */
  async ready(phone: string, isActing: boolean): Promise<void> {
    const wake = `input keyevent ${wakeKey}; wm dismiss-keyguard; sleep ${wakeSeconds}; `;
    const printed = await this.#options.run(
      phone,
      [
        `on=$(${screenState})`,
        "locked() { dumpsys trust | grep '(current)' | grep -o 'deviceLocked=[01]'; }",
        `if [ "$on" = false ] && [ "$(locked)" != deviceLocked=1 ]; then ${isActing ? wake : ""}echo off; fi`,
        "locked",
      ].join("; "),
    );
    if (printed.includes("deviceLocked=1"))
      throw new DeviceRefused(
        "The phone is locked. Ask the person to unlock it, and do not try to do so yourself.",
      );
    if (!isActing && /^off$/m.test(printed))
      throw new DeviceRefused(
        "The screen of the phone is off. device_open turns it on, and so does a key in device_act.",
      );
  }

  /** Holds the screen the other way round, and notes how it was. */
  turn(phone: string): Promise<void> {
    return this.duringDisplayChange(async () => {
      const { notes, run } = this.#options;
      const printed = await run(phone, `${turnsItself}; ${turned}; ${sizeCommand}`);
      const [itself, sideways] = printed.split("\n").map((line) => line.trim());
      if (!notes.values.turned[phone])
        notes.set({
          turned: {
            ...notes.values.turned,
            [phone]: {
              itself: itself === "1",
              sideways: Number(/^[0-3]$/.exec(sideways ?? "")?.[0] ?? 0),
            },
          },
        });
      await run(phone, turnTo("0", isOnItsSide(printed) ? "0" : "1"));
    });
  }

  putBack(phone: string): Promise<void> {
    return this.duringDisplayChange(async () => {
      const { notes, run } = this.#options;
      const { [phone]: display, ...remaining } = notes.values.display ?? {};
      const { [phone]: before, ...others } = notes.values.turned;
      const pending = { ...display };
      const failures: string[] = [];
      const restore = async (command: string, read: string) => {
        try {
          await run(phone, command);
          return await run(phone, read);
        } catch {
          return "";
        }
      };
      if (display?.appearance !== undefined) {
        const night = await restore(nightMode(display.appearance), nightCommand);
        if (appearanceOf(night) === display.appearance) delete pending.appearance;
        else failures.push("appearance");
      }
      if (display?.fontScale !== undefined) {
        const scale = await restore(fontSize(display.fontScale), fontCommand);
        if (fontScaleOf(scale) === display.fontScale) delete pending.fontScale;
        else failures.push("text size");
      }
      if (display)
        notes.set({ display: failures.length ? { ...remaining, [phone]: pending } : remaining });
      if (before) {
        const back = turnTo(before.itself ? "1" : "0", String(before.sideways));
        await run(phone, `[ "$(${turnsItself})" = 1 ] || { ${back}; }`);
        notes.set({ turned: others });
      }
      if (failures.length)
        throw new DeviceRefused("Could not restore the phone’s " + failures.join(" and ") + ".");
    });
  }

  duringDisplayChange<T>(work: () => Promise<T>): Promise<T> {
    const done = this.#turning.then(work);
    this.#turning = done.catch(() => {});
    return done;
  }
}
