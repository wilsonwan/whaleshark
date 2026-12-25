import type { Device } from "@whaleshark/protocol";

const systems: Record<Device["platform"], string> = { android: "Android", ios: "iOS" };

const ways: Record<NonNullable<Device["connection"]>, string> = {
  cable: "by cable",
  wifi: "over Wi-Fi",
};

/** The device's system for people, such as `Android 17`. */
export const systemOf = ({ platform, version }: Device) =>
  [systems[platform], version].filter(Boolean).join(" ");

/** The same with how a phone is connected, such as `Android 17 over Wi-Fi`. */
export const placeOf = (device: Device) =>
  [systemOf(device), device.connection && ways[device.connection]].filter(Boolean).join(" ");

/** Two sizes in the unit of the larger one, such as `0.9 of 2.9 GB`, or one such as `10 MB`. */
export function inSize(bytes: number, of?: number): string {
  const isLarge = (of ?? bytes) >= 1e9;
  const inUnit = (size: number) => {
    const number = size / (isLarge ? 1e9 : 1e6);
    return isLarge && number < 9.95 ? number.toFixed(1) : String(Math.round(number));
  };
  return `${inUnit(bytes)}${of === undefined ? "" : ` of ${inUnit(of)}`} ${isLarge ? "GB" : "MB"}`;
}

export const timeLeft = (seconds: number) =>
  seconds < 5400
    ? `${Math.max(1, Math.round(seconds / 60))} min left`
    : `${Math.round(seconds / 3600)} h left`;
