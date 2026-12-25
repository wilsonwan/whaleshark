import { errorCode } from "@whaleshark/protocol";
import type { Builds } from "../builds/builds.ts";
import { MethodError } from "../method-error.ts";
import type { Handlers } from "../methods.ts";
import type { Devices } from "./devices.ts";
import { DeviceRefused } from "./platform.ts";

export type DeviceHandlers = Pick<
  Handlers,
  | "devices.list"
  | "devices.unwatch"
  | "devices.attach"
  | "devices.giveBack"
  | "devices.start"
  | "devices.stop"
  | "devices.setAtOnce"
  | "devices.create"
  | "devices.change"
  | "devices.delete"
  | "devices.pair"
  | "devices.connect"
  | "devices.openBuild"
  | "devices.moreVersions"
  | "devices.toolsOffer"
  | "devices.installTools"
  | "devices.cancelTools"
  | "devices.detach"
>;

const stream = "devices";

async function answered<T>(work: Promise<T> | (() => Promise<T>)): Promise<T> {
  try {
    return await (typeof work === "function" ? work() : work);
  } catch (error) {
    if (error instanceof DeviceRefused) throw new MethodError(errorCode.failed, error.message);
    throw error;
  }
}

export function createDeviceHandlers(
  devices: Devices,
  builds: Pick<Builds, "find">,
): DeviceHandlers {
  return {
    "devices.list": ({ watch }, call) => {
      if (!watch) return devices.list();
      const { list, stop } = devices.follow((next) => call.sendEvent("devices.changed", next));
      call.subscribe(stream, stop);
      return list;
    },
    "devices.unwatch": (_params, call) => {
      call.unsubscribe(stream);
      return {};
    },
    "devices.attach": async (params, call) => {
      await devices.attach(params, call);
      return {};
    },
    "devices.giveBack": ({ device }) => {
      devices.uses.giveBack(device);
      return {};
    },
    "devices.start": async ({ device }) => {
      const { device: id } = await answered(devices.starts.start(device));
      return { device: id };
    },
    "devices.stop": async ({ device }) => {
      await answered(devices.starts.stop(device));
      return {};
    },
    "devices.setAtOnce": ({ count }) => {
      devices.starts.setAtOnce(count);
      return {};
    },
    "devices.create": async ({ settings }) => ({
      device: await answered(devices.starts.create(settings)),
    }),
    "devices.change": async ({ device, settings }) => ({
      device: await answered(devices.starts.change(device, settings)),
    }),
    "devices.delete": async ({ device }) => {
      await answered(devices.starts.delete(device));
      return {};
    },
    "devices.pair": async ({ code, address }) => ({
      state: await answered(devices.pairing((phones) => phones.pair(code, address))),
    }),
    "devices.connect": async ({ address }) => {
      await answered(devices.pairing((phones) => phones.connect(address)));
      return {};
    },
    "devices.openBuild": async ({ build, device }) => ({
      device: await answered(devices.opens.open(builds.find(build), device)),
    }),
    "devices.moreVersions": async () => ({
      versions: await answered(async () => devices.setup.moreVersions()),
    }),
    "devices.toolsOffer": ({ version }) => answered(async () => devices.setup.offer(version)),
    "devices.installTools": async ({ offer, emulator }) => {
      await answered(async () => devices.setup.install(offer, emulator));
      return {};
    },
    "devices.cancelTools": async () => {
      await answered(async () => devices.setup.cancel());
      return {};
    },
    "devices.detach": ({ transfer }, call) => {
      devices.detach(call.transfers, transfer);
      return {};
    },
  };
}
