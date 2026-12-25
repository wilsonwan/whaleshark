import {
  androidTermsAddress,
  errorCode,
  inSize,
  installDeviceToolsName,
  type Approval,
  type DeviceSetup,
  type DeviceToolsOffer,
} from "@whaleshark/protocol";
import { z } from "zod";
import { DeviceRefused } from "../devices/platform.ts";
import { MethodError } from "../method-error.ts";
import { defineTool, type ToolErrorCode, type ToolOutcome } from "./catalogue.ts";

/** The person accepts the terms of Google with it, so no mode of a session answers it. */
function question(
  { download, disk }: DeviceToolsOffer,
  kind: DeviceSetup["for"],
  computer: string,
): Approval {
  const why =
    kind === "emulators"
      ? `To run apps, ${computer} needs Google’s emulator.`
      : `To reach a phone, ${computer} needs Google’s program for that.`;
  return {
    kind: "approval",
    title: `Install the Android tools on ${computer}?`,
    more: `This accepts Google’s terms: ${androidTermsAddress}`,
    reason: `${why} This happens once: ${inSize(download)} to download, about ${inSize(disk)} on the disk.`,
    subject: { kind: "tool", name: installDeviceToolsName, input: null },
    installs: "device-tools",
    choices: [
      { id: "accept", label: "Accept and install", allows: true },
      { id: "later", label: "Not now", allows: false },
    ],
  };
}

const unwanted = {
  installed: false,
  note: "The person does not want the Android tools now. Go on without a device, and do not ask again unless they bring it up.",
};

const failure = (code: ToolErrorCode, message: string): ToolOutcome => ({
  error: `${code}: ${message}`,
  code,
});

export const installDeviceTools = defineTool({
  name: installDeviceToolsName,
  title: "Ask to install the Android tools",
  description:
    "Ask the person to install Google's Android tools on this computer. Use it when device_list says that they are missing and the work needs a device. The person sees the size and Google's terms, and only they accept them. Then it waits until the tools are installed, which takes some minutes. After that there is an emulator to start with device_start. Never install Android tools in another way.",
  area: "devices",
  core: false,
  askFirst: false,
  needsTurn: true,
  input: z.strictObject({}),
  async run({ devices, session, sessions, signal }) {
    if (!devices) return failure(errorCode.unsupported, "This server has no devices.");
    try {
      const isInstalled = await devices.installTools({
        signal,
        ask: async (offer, kind, waiting) => {
          const details = question(offer, kind, devices.computer);
          return (await sessions.askForApproval(session, details, waiting)).allows;
        },
      });
      return { text: JSON.stringify(isInstalled ? { installed: true } : unwanted) };
    } catch (error) {
      if (error instanceof DeviceRefused) return failure(errorCode.failed, error.message);
      if (error instanceof MethodError) return failure(errorCode.failed, error.message);
      return failure(errorCode.failed, "The tools were not installed. See device_list.");
    }
  },
});
