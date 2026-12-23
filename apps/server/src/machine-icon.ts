import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import type { MachineIcon } from "@whaleshark/protocol";
import { runsInWsl } from "./wsl.ts";

export interface HardwareSources {
  platform: NodeJS.Platform;
  /** The text of a file. It throws when the file cannot be read. */
  read: (path: string) => string;
  exists: (path: string) => boolean;
  /** The output of a program. It throws when the program fails. */
  run: (program: string, args: string[]) => string;
}

const systemSources: HardwareSources = {
  platform: process.platform,
  read: (path) => readFileSync(path, "utf8"),
  exists: existsSync,
  run: (program, args) =>
    execFileSync(program, args, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 2_000,
    }),
};

const virtualMachine =
  /\b(qemu|kvm|vmware|virtualbox|innotek|xen|bochs|parallels|bhyve|openstack|virtual machine|amazon ec2|google compute engine|digitalocean|droplet|hetzner|vultr|linode|alibaba cloud|dummy-virt)\b/i;
const singleBoard =
  /\b(raspberry pi|orange pi|banana pi|nano ?pi|rock ?pi|radxa|rock \d|odroid|beaglebone|beagleboard|beagleplay|jetson|pine64|rockpro64|quartz64|visionfive|libre computer|cubieboard|khadas)\b/i;
const workstationModel = /\b(workstation|thinkstation|precision)\b/i;

/** The chassis types of the SMBIOS specification, section 7.4.1. */
const chassis: Record<number, MachineIcon> = {
  3: "desktop",
  4: "desktop",
  5: "desktop",
  6: "desktop",
  7: "desktop",
  8: "laptop",
  9: "laptop",
  10: "laptop",
  13: "desktop",
  14: "laptop",
  15: "desktop",
  17: "server",
  23: "server",
  24: "desktop",
  25: "server",
  28: "server",
  29: "server",
  30: "laptop",
  31: "laptop",
  32: "laptop",
  34: "board",
  35: "mini-pc",
  36: "mini-pc",
};

const macs: [RegExp, MachineIcon][] = [
  [/virtual/i, "cloud"],
  [/macbook/i, "laptop"],
  [/mac ?mini/i, "mini-pc"],
  [/mac ?(studio|pro)/i, "workstation"],
  [/imac/i, "desktop"],
];

function detectMac(run: (program: string, args: string[]) => string): MachineIcon | undefined {
  const known = (name: string) => macs.find(([pattern]) => pattern.test(name))?.[1];
  const model = known(run("/usr/sbin/sysctl", ["-n", "hw.model"]));
  if (model) return model;
  // Since 2022 a model is only "Mac14,2", and the name is in the system profile.
  const profile = run("/usr/sbin/system_profiler", ["SPHardwareDataType"]);
  return known(/^\s*Model Name:(.*)$/m.exec(profile)?.[1] ?? "");
}

function detectLinux({ read, exists }: HardwareSources): MachineIcon | undefined {
  const text = (path: string) => {
    try {
      return read(path).replaceAll("\0", " ").trim();
    } catch {
      return "";
    }
  };
  // WSL says it is a container and shows nothing of the computer below it.
  if (runsInWsl(text("/proc/sys/kernel/osrelease"))) return undefined;
  if (
    exists("/.dockerenv") ||
    exists("/run/.containerenv") ||
    text("/run/systemd/container") !== ""
  )
    return "container";
  const dmi = (name: string) => text(`/sys/class/dmi/id/${name}`);
  const product = `${dmi("sys_vendor")} ${dmi("product_name")}`;
  const tree = `${text("/proc/device-tree/model")} ${text("/proc/device-tree/compatible")}`;
  const processorFlags = /^flags\s*:.*$/m.exec(text("/proc/cpuinfo"))?.[0] ?? "";
  if (virtualMachine.test(`${product} ${tree}`) || /\bhypervisor\b/.test(processorFlags))
    return "cloud";
  if (singleBoard.test(`${product} ${tree}`)) return "board";
  const kind = chassis[Number(dmi("chassis_type"))];
  return kind === "desktop" && workstationModel.test(product) ? "workstation" : kind;
}

/**
 * The kind of computer the server runs on, from facts that need no extra rights. Undefined when
 * they do not tell.
 */
export function detectMachineIcon(
  sources: HardwareSources = systemSources,
): MachineIcon | undefined {
  try {
    if (sources.platform === "darwin") return detectMac(sources.run);
    if (sources.platform === "linux") return detectLinux(sources);
  } catch {
    return undefined;
  }
  return undefined;
}
