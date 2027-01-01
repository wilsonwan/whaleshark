import {
  encodeDeviceAnswer,
  encodeDesktopInput,
  type DesktopInput,
  encodeDeviceInput,
  type DeviceAnswer,
  type DeviceEnding,
  type DeviceInput,
  type DeviceConditionChange,
  type DeviceConditions,
  type DeviceHelperStatus,
  type DeviceList,
  type DeviceQuality,
  type DeviceToolsOffer,
  type EmulatorSettings,
  type MoreVersion,
  type MethodName,
  type Params,
  type PhonePairing,
  type Result,
} from "@whaleshark/protocol";
import { reserveTransfer, type DesktopServer } from "../desktop";
import { shareWatch } from "./shared-watch";
import { appFailures, failed, ok, type Outcome } from "../sessions";

/** `null` when this page missed something, so that what it has is no longer whole. */
export type ScreenMessage = Uint8Array | { ended: DeviceEnding } | null;

export interface ShownScreen {
  conditions(change?: DeviceConditionChange): Promise<Outcome<DeviceConditions>>;
  reply: Promise<Outcome<unknown>>;
  answer(answer: DeviceAnswer): void;
  act(input: DeviceInput | DesktopInput): void;
  control(
    action: "take" | "copy" | { paste: string },
  ): Promise<Outcome<{ text?: string | undefined }>>;
  close(): void;
}

export interface DevicePort {
  /** Follows the devices. `changed` gets the first list too. */
  watch(changed: (list: Outcome<DeviceList>) => void): () => void;
  show(
    device: string,
    quality: DeviceQuality,
    receive: (message: ScreenMessage) => void,
  ): ShownScreen;
  /** Lets the agent go on that waits because the person used the device. */
  giveBack(device: string): void;
  startDesktop(session: string): Promise<Outcome<{ device: string }>>;
  /** Starts an emulator, or lets it wait. `device` in the answer is its id from then on. */
  start(device: string): Promise<Outcome<{ device: string }>>;
  /** Stops an emulator, or ends its wait. */
  stop(device: string): Promise<Outcome<unknown>>;
  setAtOnce(count: number): Promise<Outcome<unknown>>;
  /** Makes an emulator, which is off. */
  create(settings: EmulatorSettings): Promise<Outcome<{ device: string }>>;
  /** Changes one that the server made. One that runs starts again. */
  change(
    device: string,
    settings: EmulatorSettings,
    expected: EmulatorSettings | undefined,
  ): Promise<Outcome<{ device: string }>>;
  delete(device: string): Promise<Outcome<unknown>>;
  /** Pairs with the phone that shows the code, at `address` or wherever the server finds it. */
  pair(code: string, address?: string): Promise<Outcome<{ state: PhonePairing }>>;
  /** Connects a phone that is paired. */
  connect(address: string): Promise<Outcome<unknown>>;
  /** Installs and opens a build, on the device that fits best without `device`. */
  openBuild(build: string, device?: string): Promise<Outcome<{ device: string }>>;
  /** The versions of Android that the computer could get for new emulators. */
  moreVersions(): Promise<Outcome<{ versions: MoreVersion[] }>>;
  /** What an installation of such a version is now, or of the tools that the computer lacks. */
  offerTools(version?: string): Promise<Outcome<DeviceToolsOffer>>;
  /** Accepts the terms of the offer and begins. At the end the server makes `emulator`. */
  installTools(offer: string, emulator?: EmulatorSettings): Promise<Outcome<unknown>>;
  helpers(enabled?: boolean): Promise<Outcome<DeviceHelperStatus>>;
  cancelTools(): Promise<Outcome<unknown>>;
}

/** The devices behind one connection. */
export type DeviceSource = (connection: number) => DevicePort;

export function createDeviceServerSource(server: DesktopServer): DeviceSource {
  const watches = new Map<number, DevicePort["watch"]>();
  return (connection) => {
    async function call<M extends `devices.${string}` & MethodName>(
      method: M,
      params: Params<M>,
    ): Promise<Outcome<Result<M>>> {
      const reply = await server.request(method, params, { connection });
      if (reply.outcome === "failure") return failed(appFailures[reply.reason], reply.reason);
      if (reply.outcome === "error") return failed(reply.message, reply.code);
      if (reply.connection !== connection)
        return failed(appFailures.connection_lost, "connection_lost");
      return ok(reply.result);
    }
    const follow = (changed: (list: Outcome<DeviceList>) => void) => {
      let isStopped = false;
      const list = async () => {
        const outcome = await call("devices.list", { watch: true });
        if (!isStopped) changed(outcome);
      };
      const stop = server.onEvent((event) => {
        if (event.kind === "invalid") void list();
        else if (event.connection === connection && event.name === "devices.changed")
          changed(ok(event.data));
      });
      void list();
      return () => {
        isStopped = true;
        stop();
        void call("devices.unwatch", {});
      };
    };
    const watch = watches.get(connection) ?? shareWatch(follow);
    watches.set(connection, watch);
    return {
      watch,
      giveBack(device) {
        void call("devices.giveBack", { device });
      },
      startDesktop: (session) => call("devices.start", { session }),
      start: (device) => call("devices.start", { device }),
      stop: (device) => call("devices.stop", { device }),
      create: (settings) => call("devices.create", { settings }),
      change: (device, settings, expected) =>
        call("devices.change", { device, settings, expected }),
      delete: (device) => call("devices.delete", { device }),
      pair: (code, address) => call("devices.pair", { code, ...(address && { address }) }),
      openBuild: (build, device) => call("devices.openBuild", { build, ...(device && { device }) }),
      moreVersions: () => call("devices.moreVersions", {}),
      offerTools: (version) => call("devices.toolsOffer", { ...(version && { version }) }),
      installTools: (offer, emulator) =>
        call("devices.installTools", { offer, ...(emulator && { emulator }) }),
      helpers: (enabled) =>
        enabled === undefined
          ? call("devices.helperStatus", {})
          : call("devices.setHelpers", { enabled }),
      cancelTools: () => call("devices.cancelTools", {}),
      connect: (address) => call("devices.connect", { address }),
      setAtOnce: (count) => call("devices.setAtOnce", { count }),
      show(device, quality, receive) {
        const transfer = reserveTransfer(server);
        const stopData = server.onData?.((frame) => {
          if (frame.kind === "invalid") receive(null);
          else if (frame.connection === connection && frame.transfer === transfer)
            receive(frame.bytes);
        });
        const stopEvents = server.onEvent((event) => {
          if (
            event.kind === "event" &&
            event.connection === connection &&
            event.name === "devices.ended" &&
            event.data.transfer === transfer
          )
            receive({ ended: event.data.reason });
        });
        return {
          conditions: (change) =>
            change
              ? call("devices.setCondition", { transfer, change })
              : call("devices.conditions", { transfer }),
          reply: call("devices.attach", { device, transfer, quality }),
          answer: (answer) => server.sendData?.(transfer, encodeDeviceAnswer(answer), connection),
          control: (action) =>
            call(
              "devices.control",
              typeof action === "string"
                ? { transfer, action }
                : { transfer, action: "paste", text: action.paste },
            ),
          act: (input) =>
            server.sendData?.(
              transfer,
              input.type === "pointer" || input.type === "keysym"
                ? encodeDesktopInput(input)
                : encodeDeviceInput(input),
              connection,
            ),
          close() {
            stopData?.();
            stopEvents();
            void call("devices.detach", { transfer });
          },
        };
      },
    };
  };
}
