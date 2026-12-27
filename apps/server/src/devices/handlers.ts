import {
  agentDesktopsFeature,
  desktopControlFeature,
  desktopPasteFeature,
  errorCode,
} from "@whaleshark/protocol";
import type { Builds } from "../builds/builds.ts";
import { MethodError } from "../method-error.ts";
import type { Handlers, Call } from "../methods.ts";
import { desktopId } from "./desktops.ts";
import type { Devices } from "./devices.ts";
import { DeviceRefused } from "./platform.ts";

export type DeviceHandlers = Pick<
  Handlers,
  | "devices.list"
  | "devices.unwatch"
  | "devices.control"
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
  const desktops = (call: Call) =>
    call.features?.includes(agentDesktopsFeature) ? devices.desktops : undefined;
  const requireDesktop = (call: Call) => {
    const service = desktops(call);
    if (!service)
      throw new MethodError(errorCode.notFound, "This connection has no Linux desktops.");
    return service;
  };
  const android = (device: string | undefined) => {
    if (device && desktopId(device))
      throw new MethodError(errorCode.invalidParams, "A Linux desktop is not an Android emulator.");
  };
  return {
    "devices.list": ({ watch }, call) => {
      const service = desktops(call);
      service?.check();
      if (!watch && !service) return devices.list();
      const { list, stop } = devices.follow(
        (next) => call.sendEvent("devices.changed", next),
        !!service,
      );
      if (!watch) return list.finally(stop);
      call.subscribe(stream, stop);
      return list;
    },
    "devices.unwatch": (_params, call) => {
      call.unsubscribe(stream);
      return {};
    },
    "devices.attach": async (params, call) => {
      if (desktopId(params.device)) requireDesktop(call);
      await devices.attach(params, call);
      return {};
    },
    "devices.control": (params, call) => {
      requireDesktop(call);
      const hasControl = call.features?.includes(desktopControlFeature) ?? false;
      if (params.action !== "paste" && !hasControl)
        throw new MethodError(errorCode.unsupported, "Desktop control is unavailable.");
      if (params.action === "paste" && !call.features?.includes(desktopPasteFeature))
        throw new MethodError(errorCode.unsupported, "Desktop paste is unavailable.");
      return devices.control(call.transfers, params, hasControl);
    },
    "devices.giveBack": ({ device }, call) => {
      if (desktopId(device)) requireDesktop(call);
      devices.giveBack(call.transfers, device);
      return {};
    },
    "devices.start": async (params, call) => {
      if ("session" in params)
        return { device: await answered(requireDesktop(call).start(params.session)) };
      const { device } = params;
      if (desktopId(device)) {
        const service = requireDesktop(call);
        const row = service.rows().find((d) => d.id === device);
        if (!row?.session) throw new MethodError(errorCode.notFound, "That desktop has stopped.");
        return { device: await answered(service.start(row.session)) };
      }
      const { device: id } = await answered(devices.starts.start(device));
      return { device: id };
    },
    "devices.stop": async ({ device }, call) => {
      await answered(
        desktopId(device) ? requireDesktop(call).stop(device) : devices.starts.stop(device),
      );
      return {};
    },
    "devices.setAtOnce": ({ count }) => {
      devices.starts.setAtOnce(count);
      return {};
    },
    "devices.create": async ({ settings, device, kind }) => {
      android(device);
      if (kind === "desktop")
        throw new MethodError(
          errorCode.invalidParams,
          "Use devices.start with a session to start a desktop.",
        );
      return { device: await answered(devices.starts.create(settings)) };
    },
    "devices.change": async ({ device, settings, expected }) => {
      android(device);
      return { device: await answered(devices.starts.change(device, settings, expected)) };
    },
    "devices.delete": async ({ device }) => {
      android(device);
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
    "devices.openBuild": async ({ build, device }) => {
      android(device);
      return { device: await answered(devices.opens.open(builds.find(build), device)) };
    },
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
