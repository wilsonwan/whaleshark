import type { NeedsPersonReason, NotInstalledReason, ServerState } from "../desktop/server";
import type { MachineSummary } from "../machines/interface";
import { inSentence } from "../machines/name";
import type { ConnectionStatus } from "../sessions";

export type ConnectionTone = "sample" | "off" | "connected" | "trying" | "failed";

export interface Summary {
  text: string;
  tone: ConnectionTone;
}

const needsPersonText = {
  auth: "Sign-in needed",
  "host-key-unknown": "Host key not known",
  "host-key-changed": "Host key changed",
  "not-listed": "Not the computer on your list",
} as const;

const notInstalledText = {
  missing: "Server not installed",
  old: "Server needs an update",
  "no-linux": "Linux not set up",
  "no-systemd": "Linux needs a change",
} as const;

export function stateSummary(state: ServerState): Summary {
  switch (state.state) {
    case "no-machine":
      return { text: "No connection", tone: "off" };
    case "connecting":
      return { text: state.starting ? "Server starting" : "Connecting", tone: "trying" };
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
      return { text: notInstalledText[state.reason], tone: "failed" };
  }
}

export const installingSummary: Summary = { text: "Installing the server", tone: "trying" };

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
  inLinuxOnWindows: boolean,
): NoticeText | undefined {
  const where = inSentence(machine.name);
  switch (state.state) {
    case "no-machine":
      return undefined;
    case "connecting":
      return state.starting
        ? {
            title: `The server on ${where} is starting.`,
            advice: "The app connects as soon as the server answers.",
          }
        : undefined;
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
      return notInstalledNotice(state.reason, where, machine.local, inLinuxOnWindows);
  }
}

function notInstalledNotice(
  reason: NotInstalledReason,
  where: string,
  local: boolean,
  inLinuxOnWindows: boolean,
): NoticeText {
  switch (reason) {
    case "missing":
      return {
        title: `The Whaleshark server is not installed on ${where}.`,
        advice: local
          ? inLinuxOnWindows
            ? "It runs your agents, in Linux on this computer. Install it there with one press."
            : "It runs your agents on this computer. Install it with one press."
          : "Install the server there. This app checks again every 5 minutes.",
      };
    case "old":
      return {
        title: `The server on ${where} is too old for this app. Update the server.`,
        ...(!local && { advice: "This app checks again every 5 minutes." }),
      };
    case "no-linux":
      return {
        title: "This computer has no Linux yet.",
        advice:
          "Whaleshark's server runs in Linux, which Windows can run beside your other programs. Set it up, or add a connection to another computer.",
      };
    case "no-systemd":
      return {
        title: "Linux on this computer needs one change.",
        advice:
          "The server needs systemd, the part of Linux that keeps programs running. It is turned off.",
      };
  }
}

function needsPersonNotice(reason: NeedsPersonReason, name: string): NoticeText {
  switch (reason) {
    case "auth":
      return {
        title: `${name} needs you to sign in.`,
        advice: "Press Connect to sign in.",
      };
    case "host-key-unknown":
      return {
        title: `The host key of ${name} is not known.`,
        advice: "Press Connect to check the host key.",
      };
    case "host-key-changed":
      return {
        title: `The host key of ${name} has changed.`,
      };
    case "not-listed":
      return {
        title: `${name} is not the computer on your list.`,
      };
  }
}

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

export function directorySummary(machine: import("../sessions").SourceMachine): Summary {
  if (!machine.active) return { text: "Not connected", tone: "off" };
  const status = machine.connection;
  if (status.source === "sample") return { text: "Connected", tone: "connected" };
  if (status.state.state === "connected") {
    if (status.tooOld) return { text: "Server needs an update", tone: "failed" };
    if (!status.live) return { text: "Syncing", tone: "trying" };
  }
  if (status.state.state === "needs-person") return { text: "Needs you", tone: "failed" };
  return stateSummary(status.state);
}

export function machineDescription(machine: import("../sessions").SourceMachine) {
  const summary = directorySummary(machine);
  return (
    "On " +
    inSentence(machine.name) +
    ", " +
    summary.text.charAt(0).toLowerCase() +
    summary.text.slice(1) +
    (summary.tone === "connected" ? "" : " (last known state)")
  );
}

/** Where a row's connection is: its name, and its state while it is not connected. */
export function machinePlace(machine: import("../sessions").SourceMachine) {
  return directorySummary(machine).tone === "connected"
    ? "On " + inSentence(machine.name)
    : machineDescription(machine);
}

const severity = [
  "needs-person",
  "incompatible",
  "unavailable",
  "not-installed",
  "not-running",
  "connecting",
  "connected",
];
export function allSummary(machines: readonly import("../sessions").SourceMachine[]): Summary {
  let worst = severity.length;
  let summary: Summary = { text: "Not connected", tone: "off" };
  for (const machine of machines) {
    if (!machine.active) continue;
    const status = machine.connection;
    if (
      machines.length > 1 &&
      status.source === "server" &&
      status.state.state === "not-installed" &&
      status.state.reason === "no-linux"
    )
      continue;
    const state =
      status.source === "sample"
        ? "connected"
        : status.state.state !== "connected"
          ? status.state.state
          : status.tooOld
            ? "not-installed"
            : !status.live
              ? "connecting"
              : "connected";
    const rank = severity.indexOf(state);
    if (rank < worst) {
      worst = rank;
      summary = directorySummary(machine);
    }
  }
  return summary;
}

const awakeProblems: Partial<Record<string, string>> = {
  unavailable: "It does not let the server keep it awake.",
  "sign-in-screen":
    "Its sign-in screen has its own power settings. While a person is signed in there, it stays awake.",
};

export function awakeProblemText(problem: string): string {
  return `The computer may go to sleep while an agent works. ${awakeProblems[problem] ?? ""}`.trim();
}
