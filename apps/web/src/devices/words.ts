import type { Device } from "@whaleshark/protocol";

const systems: Record<Device["platform"], string> = { android: "Android", ios: "iOS" };

/** The device's system for people, such as `Android 17`. */
export const systemOf = ({ platform, version }: Device) =>
  [systems[platform], version].filter(Boolean).join(" ");
