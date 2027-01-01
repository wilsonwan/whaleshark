import type { DeviceConditions, DeviceConditionChange } from "@whaleshark/protocol";
import { DeviceRefused } from "./platform.ts";

export const nightCommand = "cmd uimode night";
export const fontCommand = "settings get system font_scale";
export const nightMode = (mode: NonNullable<DeviceConditions["appearance"]>) =>
  nightCommand + " " + ({ auto: "auto", light: "no", dark: "yes" } as const)[mode];
export const fontSize = (scale: number) => "settings put system font_scale " + String(scale);
export const fontScaleOf = (text: string) => (text.trim() === "null" ? 1 : Number(text));
export function appearanceOf(text: string) {
  const mode = /Night mode:\s*(yes|no|auto)\b/i.exec(text)?.[1]?.toLowerCase();
  return mode === "yes" ? "dark" : mode === "no" ? "light" : mode === "auto" ? "auto" : undefined;
}

type Network = NonNullable<DeviceConditions["network"]>;
const rates = { normal: 0, slow: 256, fast: 10000 };
function networkOf(status: string) {
  const down = /download speed:\s*([\d.]+)\s*bits\/s/i.exec(status)?.[1];
  const up = /upload speed:\s*([\d.]+)\s*bits\/s/i.exec(status)?.[1];
  if (!down || !up || Number(down) !== Number(up)) return;
  return (Object.keys(rates) as Network[]).find((key) => rates[key] * 1000 === Number(down));
}
function postureOf(states: string, current: string) {
  const ids = new Map<boolean, string>();
  for (const match of states.matchAll(
    /(?:identifier|id)\s*=\s*(\d+)[^\n}]*?name\s*=\s*["']?([\w-]+)/gi,
  )) {
    const name = match[2]?.toUpperCase();
    if (name === "CLOSED" || name === "FOLDED") ids.set(true, match[1]!);
    if (name === "OPENED" || name === "OPEN" || name === "UNFOLDED") ids.set(false, match[1]!);
  }
  const now = /(?:identifier|id)\s*=\s*(\d+)|^\s*(\d+)\s*$/im.exec(current);
  const id = now?.[1] ?? now?.[2];
  if (ids.size !== 2 || !id || ![...ids.values()].includes(id)) return;
  return { folded: ids.get(true) === id, ids };
}
type DisplayChange = Extract<DeviceConditionChange, { kind: "appearance" | "fontScale" }>;
export interface ConditionTarget {
  emulator: boolean;
  run(command: string): Promise<string>;
  console?: (...args: string[]) => Promise<string>;
  remember?: (change: DisplayChange, current: DeviceConditions) => void;
  check(): void;
  location: DeviceConditions["location"];
}

async function read(target: ConditionTarget) {
  const [night, font, windows, states, current, status] = await Promise.all([
    target.run(nightCommand),
    target.run(fontCommand),
    target.run("dumpsys window displays | grep -E 'mCurrentFocus|mFocusedApp'"),
    target.emulator ? target.run("cmd device_state print-states") : "",
    target.emulator ? target.run("cmd device_state state") : "",
    target.console?.("network", "status").catch(() => undefined),
  ]);
  const values: DeviceConditions = { available: [] };
  const app = /\b([\w.]+)\//.exec(windows)?.[1];
  if (app) values.app = app.slice(0, 512);
  const appearance = appearanceOf(night);
  if (appearance) {
    values.available.push("appearance");
    values.appearance = appearance;
  }
  const scale = fontScaleOf(font);
  if (Number.isFinite(scale) && scale > 0) {
    values.available.push("fontScale");
    values.fontScale = scale;
  }
  const posture = postureOf(states, current);
  if (posture) {
    values.available.push("folded");
    values.folded = posture.folded;
  }
  if (target.console) {
    values.available.push("location");
    if (target.location) values.location = target.location;
    if (status && /download speed/i.test(status)) {
      values.available.push("network");
      values.network = networkOf(status);
    }
  }
  return { values, posture };
}

export async function androidConditions(target: ConditionTarget, change?: DeviceConditionChange) {
  const { values, posture } = await read(target);
  if (!change) return values;
  if (!values.available.includes(change.kind))
    throw new DeviceRefused("This setting is unavailable on this device.");
  target.check();
  switch (change.kind) {
    case "appearance":
    case "fontScale":
      target.remember?.(change, values);
      await target.run(
        change.kind === "appearance" ? nightMode(change.value) : fontSize(change.value),
      );
      break;
    case "folded":
      await target.run("cmd device_state state " + posture!.ids.get(change.value));
      break;
    case "network":
      await target.console!(
        "network",
        "speed",
        change.value === "normal" ? "full" : String(rates[change.value]),
      );
      break;
    case "location":
      await target.console!("geo", "fix", String(change.longitude), String(change.latitude));
      target.location = { latitude: change.latitude, longitude: change.longitude };
      break;
  }
  target.check();
  const after = await read(target);
  if (change.kind !== "location" && after.values[change.kind] !== change.value)
    throw new DeviceRefused("Android did not confirm this change. Check the device and try again.");
  return after.values;
}
