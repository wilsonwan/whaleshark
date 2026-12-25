import type { DevicePlace } from "@whaleshark/protocol";
import {
  DeviceRefused,
  type DeviceAction,
  type DeviceLogWish,
  type OpenTarget,
  type Photo,
} from "./platform.ts";
import { keyCodes } from "./scrcpy-control.ts";
import { turnCommand } from "./scrcpy.ts";
import type { ScreenSize } from "./scrcpy-stream.ts";

const holdMs = 800;
const swipeMs = 300;
/** Until the screen has turned, so that the next look shows it. */
const turnSeconds = 1;
/** Until a field that was tapped takes keys. */
const focusSeconds = 0.3;
/** `input` types only what a keyboard of the device has, one key after the other. */
const maxTypedText = 300;
const typed = /^[\x20-\x7e]*$/;
/** Android's `KeyEvent.KEYCODE_CTRL_LEFT` and `KEYCODE_A`. */
const selectAll = "input keycombination 113 29";

/** One word for the device's shell, whatever is in it. */
export const quote = (word: string) => `'${word.replaceAll("'", `'\\''`)}'`;

export const canBeTyped = (text: string) => text.length <= maxTypedText && typed.test(text);

/** `input text` takes `%s` for a space, so a text with these two signs goes in two parts. */
function typeCommands(text: string): string[] {
  return text
    .split(/(?<=%)(?=s)/)
    .filter(Boolean)
    .map((part) => `input text ${quote(part.replaceAll(" ", "%s"))}`);
}

/** Empties the field that has the focus. */
const clearCommand = `${selectAll} && input keyevent ${keyCodes.backspace}`;

/** All of the action, but for a text that cannot be typed, which is then to be pasted. */
export function actionCommand(action: DeviceAction, size: ScreenSize): string {
  const at = ({ x, y }: DevicePlace) =>
    `${Math.min(size.width - 1, Math.floor(x * size.width))} ${Math.min(size.height - 1, Math.floor(y * size.height))}`;
  switch (action.type) {
    case "tap":
      return `input tap ${at(action)}`;
    case "hold":
      return `input swipe ${at(action)} ${at(action)} ${holdMs}`;
    case "swipe":
      return `input swipe ${at(action.from)} ${at(action.to)} ${swipeMs}`;
    case "key":
      return `input keyevent ${keyCodes[action.key]}`;
    case "text":
      return [
        ...(action.at ? [`input tap ${at(action.at)}`, `sleep ${focusSeconds}`] : []),
        ...(action.replaces ? [clearCommand] : []),
        ...(canBeTyped(action.text) ? typeCommands(action.text) : []),
        "true",
      ].join(" && ");
    case "rotate":
      return `${turnCommand}; sleep ${turnSeconds}`;
  }
}

const packageName = /^[a-zA-Z][\w]*(?:\.[a-zA-Z][\w]*)+$/;

function checkedApp(app: string): string {
  if (packageName.test(app)) return app;
  throw new DeviceRefused("Give the app by its package name, such as com.example.app.");
}

const failures: [RegExp, string][] = [
  [
    /INSTALL_FAILED_UPDATE_INCOMPATIBLE/,
    "The device has this app with another signature. Remove that one first, if its data may go.",
  ],
  [/INSTALL_FAILED_VERSION_DOWNGRADE/, "The device has a newer version of this app."],
  [/INSTALL_FAILED_NO_MATCHING_ABIS/, "The app has no code for the processor of this device."],
  [/INSTALL_FAILED_OLDER_SDK/, "The app needs a newer Android than this device has."],
  [/INSTALL_FAILED_INSUFFICIENT_STORAGE/, "The device has too little space left."],
  [/INSTALL_PARSE_FAILED|INVALID_APK/, "The device cannot read this file as an app."],
];

/** Takes the bytes of the file from its input. */
export const installCommand = (size: number) => `cmd package install -r -t -S ${size} 2>&1`;

export function checkInstalled(printed: string): void {
  if (/^Success/m.test(printed)) return;
  const [code] = /INSTALL_[A-Z_]+/.exec(printed) ?? [];
  const known = failures.find(([pattern]) => pattern.test(printed))?.[1];
  throw new DeviceRefused(
    `${known ?? "The device did not install the app."}${code ? ` (${code})` : ""}`,
  );
}

export function openCommand({ app, link, isFresh }: OpenTarget): string {
  const name = app === undefined ? undefined : quote(checkedApp(app));
  const start = `am start -W${isFresh && name ? " -S" : ""}`;
  if (link !== undefined)
    return `${start} -a android.intent.action.VIEW -d ${quote(link)}${name ? ` -p ${name}` : ""} 2>&1`;
  if (name === undefined) throw new DeviceRefused("Give an app or a link to open.");
  return [
    `it=$(cmd package resolve-activity --brief -a android.intent.action.MAIN -c android.intent.category.LAUNCHER ${name} | tail -n 1)`,
    `case "$it" in */*) ${start} -n "$it" 2>&1;; *) echo "Error: no launcher";; esac`,
  ].join("; ");
}

export function checkOpened(printed: string, { app, link }: OpenTarget): void {
  if (!/^(?:Error|Exception|Security exception)\b/im.test(printed)) return;
  throw new DeviceRefused(
    link === undefined
      ? `The device has no app ${app} that can be opened. Install it first.`
      : "No app on the device opens this link.",
  );
}

/** `logcat -t` counts the lines before its filters, so the end is cut off by `tail`. */
export function logCommand({ lines, app, hasOnlyProblems }: DeviceLogWish): string {
  const level = hasOnlyProblems ? " '*:W'" : "";
  const end = ` | tail -n ${lines}`;
  if (app === undefined) return `logcat -d -v time${level}${end}`;
  const name = quote(checkedApp(app));
  return [
    `uid=$(cmd package list packages -U ${name} | sed -n ${quote(`s/^package:${app.replaceAll(".", "\\.")} uid:\\([0-9]*\\).*/\\1/p`)})`,
    `if [ -n "$uid" ]; then logcat -d -v time --uid="$uid"${level}${end}; else echo ${quote(noSuchApp)}; fi`,
  ].join("; ");
}
export const noSuchApp = "whaleshark: no such app";

const bytesPerPixel = 4;

/** What `screencap` prints without a format: numbers of 4 bytes in front, then the pixels. */
export function readPhoto(printed: Buffer): Photo {
  const [width, height] =
    printed.length > 16 ? [printed.readUInt32LE(0), printed.readUInt32LE(4)] : [0, 0];
  const size = width * height * bytesPerPixel;
  if (!size || printed.length < size + 12 || printed.length > size + 16)
    throw new DeviceRefused("The device gave no picture.");
  return { width, height, pixels: printed.subarray(printed.length - size) };
}
