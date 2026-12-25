import { createHash } from "node:crypto";
import { maxDeviceNameLength, maxDeviceVersionLength } from "@whaleshark/protocol";
import { clean } from "./android-tools.ts";

export interface Details {
  /** The name of the files of an emulator. */
  avd: string;
  version?: string;
  hasStarted: boolean;
  /** What the maker calls it. */
  name: string;
  /** The number that the maker gave it. */
  serial: string;
  isTablet: boolean;
  mark?: string;
}

/** Where makers put the name that people know. Android has no such property of its own. */
const titles = [
  "ro.product.marketname",
  "ro.config.marketing_name",
  "ro.vendor.oplus.market.name",
] as const;

export const detailsCommand = [
  "ro.boot.qemu.avd_name",
  "ro.build.version.release",
  "sys.boot_completed",
  "ro.serialno",
  "ro.product.brand",
  "ro.product.model",
  ...titles,
  "ro.build.characteristics",
]
  .map((name) => `getprop ${name}`)
  .concat("cat /proc/sys/kernel/random/boot_id")
  .join("; ");

/** Many makers have only a number for a model, which says more with their name before it. */
function nameOf(brand: string, model: string, title: string | undefined): string {
  const isNumber = /^\S*\d\S*$/.test(model);
  const maker = brand.charAt(0).toUpperCase() + brand.slice(1);
  return clean(title || (isNumber ? `${maker} ${model}` : model), maxDeviceNameLength);
}

const bootId = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const markOf = (boot: string) =>
  createHash("sha256").update(`whaleshark ${boot}`).digest("hex").slice(0, 32);

export function readDetails(printed: string): Details {
  const lines = printed.split("\n").map((line) => line.trim());
  const [avd = "", release = "", started = "", serial = "", brand = "", model = ""] = lines;
  const version = clean(release, maxDeviceVersionLength);
  const boot = lines.find((line) => bootId.test(line));
  const title = lines.slice(6, 6 + titles.length).find(Boolean);
  const characteristics = lines[6 + titles.length] ?? "";
  return {
    avd,
    ...(version && { version }),
    hasStarted: started === "1",
    name: nameOf(brand, model, title),
    serial,
    isTablet: characteristics.split(",").includes("tablet"),
    ...(boot && { mark: markOf(boot) }),
  };
}
