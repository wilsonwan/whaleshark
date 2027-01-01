export {
  type Desktop,
  type WindowsServer,
  type WindowsServerMode,
  backgroundOf,
  type DesktopPlatform,
  type DesktopWindow,
  type DesktopSetup,
  type Progress,
  readDesktop,
  startupDesktop,
  type SetupReply,
  type SetupReport,
} from "./desktop";
export { type DesktopLinux, type LinuxSetup, type LinuxState, useLinux } from "./linux";
export {
  type DesktopPhones,
  type DoorAgreement,
  type DoorNeeds,
  type OpenNetwork,
  type PhonesDoor,
  usePhonesDoor,
} from "./linux-phones";
export { type DesktopNotifications, type Given } from "./notifications";
export {
  type DesktopServer,
  localMachine,
  readState,
  type MachineState,
  type NotInstalledReason,
  type RequestOutcome,
  type ServerEventMessage,
  type ServerState,
} from "./server";
export type { DesktopQuitKey, QuitHint } from "./quit-key";
export { reserveTransfer } from "./transfers";
export type { DesktopZoom } from "./zoom";
export {
  type BackgroundState,
  type DesktopBackground,
  useBackground,
  useSetBackground,
} from "./linux-background";
export { permissionName, pressYes } from "./permission";
