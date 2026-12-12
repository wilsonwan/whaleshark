import type { NeedsPersonReason, ServerState } from "../desktop/server";
import type { MachineSummary } from "../machines/interface";
import type { ConnectionStatus } from "../sessions/data";

export type ConnectionTone = "sample" | "off" | "connected" | "trying" | "failed";

export interface Summary {
  text: string;
  tone: ConnectionTone;
}

const needsPersonText = {
  auth: "Sign-in needed",
  "host-key-unknown": "Host key not known",
  "host-key-changed": "Host key changed",
} as const;

export function stateSummary(state: ServerState): Summary {
  switch (state.state) {
    case "connecting":
      return { text: "Connecting", tone: "trying" };
    case "connected":
      return { text: "Connected", tone: "connected" };
    case "not-running":
      return state.connectedBefore
        ? { text: "Reconnecting", tone: "trying" }
        : { text: "Server not running", tone: "failed" };
    case "unavailable":
      return state.connectedBefore
        ? { text: "Reconnecting", tone: "trying" }
        : { text: "Cannot reach the server", tone: "failed" };
    case "incompatible":
      return { text: "Server incompatible", tone: "failed" };
    case "needs-person":
      return { text: needsPersonText[state.reason], tone: "failed" };
    case "not-installed":
      return state.reason === "missing"
        ? { text: "Server not installed", tone: "failed" }
        : { text: "Server needs an update", tone: "failed" };
  }
}

export function machineSummary(machine: MachineSummary): Summary {
  return machine.active ? stateSummary(machine.state) : { text: "Not connected", tone: "off" };
}

export function connectionSummary(status: ConnectionStatus): Summary {
  if (status.source === "sample") return { text: "Sample data", tone: "sample" };
  const { state } = status;
  if (state.state === "connected") {
    if (status.tooOld) return { text: "Server needs an update", tone: "failed" };
    return {
      text: status.machine ? `Connected to ${status.machine}` : "Connected",
      tone: "connected",
    };
  }
  return stateSummary(state);
}

export interface NoticeMachine {
  name: string;
  local: boolean;
}

export interface NoticeText {
  title: string;
  advice?: string;
}

export function noticeText(
  state: ServerState,
  machine: NoticeMachine,
  tooOld: boolean,
): NoticeText | undefined {
  const where = machine.local ? "this computer" : machine.name;
  switch (state.state) {
    case "connecting":
      return undefined;
    case "connected":
      return tooOld
        ? { title: `The server on ${where} is too old for this app. Update the server.` }
        : undefined;
    case "not-running":
      return { title: `No Whaleshark server is running on ${where}.` };
    case "unavailable":
      return {
        title: machine.local ? "Cannot reach the server." : `Cannot reach ${machine.name}.`,
      };
    case "incompatible":
      return { title: "This app and the server cannot work together." };
    case "needs-person":
      return needsPersonNotice(state.reason, machine.name);
    case "not-installed":
      return state.reason === "missing"
        ? {
            title: `Whaleshark is not installed on ${machine.name}.`,
            advice: "Install the server there. This app checks again every 5 minutes.",
          }
        : {
            title: `The server on ${machine.name} is too old for this app. Update the server.`,
            advice: "This app checks again every 5 minutes.",
          };
  }
}

function needsPersonNotice(reason: NeedsPersonReason, name: string): NoticeText {
  switch (reason) {
    case "auth":
      return {
        title: `${name} refused the sign-in.`,
        advice:
          "Whaleshark cannot ask for a password here. Add your key to the SSH agent, or name the key in this connection, then try again.",
      };
    case "host-key-unknown":
      return {
        title: `The host key of ${name} is not known.`,
        advice: "Connect to it once with ssh in a terminal to check its key, then try again.",
      };
    case "host-key-changed":
      return {
        title: `The host key of ${name} has changed.`,
        advice:
          "Find out why before you connect. If the change is expected, remove the old key from your known_hosts file, then try again.",
      };
  }
}

/** The dot's class for each tone, from the design tokens. */
export const toneDot: Record<ConnectionTone, string> = {
  sample: "bg-subtle",
  off: "bg-subtle",
  connected: "bg-done",
  trying: "bg-appr-badge-fg",
  failed: "bg-error",
};

/** Which side to update when the majors differ: the one with the lower major. */
export function sideToUpdate(serverProtocol: number, appProtocol: number): "server" | "app" {
  return serverProtocol < appProtocol ? "server" : "app";
}
