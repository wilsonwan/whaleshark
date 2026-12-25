import type { Handlers } from "../methods.ts";
import type { Devices } from "./devices.ts";

export type DeviceHandlers = Pick<
  Handlers,
  "devices.list" | "devices.unwatch" | "devices.attach" | "devices.giveBack" | "devices.detach"
>;

const stream = "devices";

export function createDeviceHandlers(devices: Devices): DeviceHandlers {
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
    "devices.detach": ({ transfer }, call) => {
      devices.detach(call.transfers, transfer);
      return {};
    },
  };
}
