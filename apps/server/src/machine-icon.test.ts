import { describe, expect, test } from "vite-plus/test";
import { detectMachineIcon, type HardwareSources } from "./machine-icon.ts";

const dmi = (name: string) => `/sys/class/dmi/id/${name}`;

function linux(files: Record<string, string>) {
  const sources: HardwareSources = {
    platform: "linux",
    read: (path) => {
      const text = files[path];
      if (text === undefined) throw new Error("ENOENT");
      return text;
    },
    exists: (path) => path in files,
    run: () => {
      throw new Error("not on Linux");
    },
  };
  return detectMachineIcon(sources);
}

const computer = (product: string, type: string, vendor = "Vendor") => ({
  [dmi("sys_vendor")]: `${vendor}\n`,
  [dmi("product_name")]: `${product}\n`,
  [dmi("chassis_type")]: `${type}\n`,
});

describe("Linux", () => {
  test.each([
    ["3", "desktop"],
    ["10", "laptop"],
    ["23", "server"],
    ["35", "mini-pc"],
    ["34", "board"],
    ["1", undefined],
    ["", undefined],
  ])("chassis type %j is %s", (type, icon) => {
    expect(linux(computer("System Product Name", type))).toBe(icon);
  });

  test("a desktop whose model is a workstation is one, and a laptop stays a laptop", () => {
    expect(linux(computer("Precision 3660", "3"))).toBe("workstation");
    expect(linux(computer("Precision 5570", "10"))).toBe("laptop");
  });

  test.each([
    ["the vendor", computer("Standard PC", "1", "QEMU")],
    ["the product", computer("VMware Virtual Platform", "1")],
    ["the device tree", { "/proc/device-tree/compatible": "linux,dummy-virt\0" }],
    [
      "the processor",
      { ...computer("Server", "23"), "/proc/cpuinfo": "flags\t\t: fpu hypervisor lm\n" },
    ],
  ])("a virtual machine is known by %s", (_name, files) => {
    expect(linux(files)).toBe("cloud");
  });

  test.each(["/.dockerenv", "/run/.containerenv"])("%s is in a container", (path) => {
    expect(linux({ ...computer("Standard PC", "3", "QEMU"), [path]: "" })).toBe("container");
  });

  test("systemd names its container", () => {
    expect(linux({ "/run/systemd/container": "lxc\n" })).toBe("container");
  });

  test("WSL does not tell", () => {
    expect(
      linux({
        "/proc/sys/kernel/osrelease": "6.6.87-microsoft-standard-WSL2\n",
        "/run/systemd/container": "wsl\n",
        "/proc/cpuinfo": "flags : hypervisor\n",
      }),
    ).toBeUndefined();
  });

  test("a Raspberry Pi is a board", () => {
    expect(linux({ "/proc/device-tree/model": "Raspberry Pi 5 Model B Rev 1.0\0" })).toBe("board");
  });

  test("nothing that can be read gives nothing", () => {
    expect(linux({})).toBeUndefined();
  });
});

describe("macOS", () => {
  const mac = (model: string, profile?: string) =>
    detectMachineIcon({
      platform: "darwin",
      read: () => "",
      exists: () => false,
      run: (program) => {
        if (program.endsWith("sysctl")) return `${model}\n`;
        if (profile === undefined) throw new Error("timed out");
        return profile;
      },
    });

  test.each([
    ["MacBookPro18,3", "laptop"],
    ["Macmini9,1", "mini-pc"],
    ["iMac21,1", "desktop"],
    ["MacPro7,1", "workstation"],
    ["VirtualMac2,1", "cloud"],
  ])("%s is %s", (model, icon) => {
    expect(mac(model)).toBe(icon);
  });

  test.each([
    ["MacBook Air", "laptop"],
    ["Mac mini", "mini-pc"],
    ["Mac Studio", "workstation"],
    ["Mac Something", undefined],
  ])("a newer model is known by its name, %s", (name, icon) => {
    expect(mac("Mac14,2", `Hardware:\n      Model Name: ${name}\n      Chip: Apple M2\n`)).toBe(
      icon,
    );
  });

  test("a program that fails gives nothing", () => {
    expect(mac("Mac14,2")).toBeUndefined();
  });
});

test("another system gives nothing", () => {
  const none = () => {
    throw new Error("not read");
  };
  expect(
    detectMachineIcon({ platform: "win32", read: none, exists: none, run: none }),
  ).toBeUndefined();
});
