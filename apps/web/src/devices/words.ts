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
