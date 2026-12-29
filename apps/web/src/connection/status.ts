import type { ServerState } from "../desktop/server";
import type { MachineSummary } from "../machines/interface";
import { inSentence } from "../machines/name";
import type { ConnectionStatus } from "../sessions";
import { refusalOf, refusalWords, type Refusal } from "./words";

/** `needs` waits for the person, and `failed` went wrong without anything they could have done. */
export type ConnectionTone = "sample" | "off" | "connected" | "trying" | "needs" | "failed";

export interface Summary {
  text: string;
  tone: ConnectionTone;
}

const failures: ReadonlySet<Refusal> = new Set(["unreachable", "stopped"]);

/** Nothing is wrong: the computer is not in use now. */
const quiet: ReadonlySet<Refusal> = new Set(["off", "offline"]);

const refused = (refusal: Refusal): Summary => ({
  text: refusalWords[refusal].short,
  tone: quiet.has(refusal) ? "off" : failures.has(refusal) ? "failed" : "needs",
});

export function stateSummary(state: ServerState): Summary {
  if ("connectedBefore" in state && state.connectedBefore)
    return { text: "Reconnecting", tone: "trying" };
  const refusal = refusalOf(state);
  if (refusal) return refused(refusal);
  if (state.state === "connected") return { text: "Connected", tone: "connected" };
  if (state.state === "connecting")
    return { text: state.starting ? "The server is starting" : "Connecting", tone: "trying" };
  return { text: "No connection", tone: "off" };
}

export const installingSummary: Summary = { text: "Installing the server", tone: "trying" };

export function machineSummary(machine: MachineSummary): Summary {
  return machine.active ? stateSummary(machine.state) : refused("off");
}

export function connectionSummary(status: ConnectionStatus): Summary {
  if (status.source === "sample") return { text: "Sample data", tone: "sample" };
  const { state } = status;
  if (state.state === "connected") {
    if (status.tooOld) return refused("server-old");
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
  if (state.state === "connecting")
    return state.starting
      ? {
          title: `The server on ${inSentence(machine.name)} is starting.`,
          advice: "The app connects as soon as the server answers.",
        }
      : undefined;
  const refusal = tooOld && state.state === "connected" ? "server-old" : refusalOf(state);
  if (!refusal) return undefined;
  const advice = adviceFor(refusal, machine.local, inLinuxOnWindows);
  return {
    title:
      refusal === "unreachable" && machine.local
        ? "The server on this computer cannot be reached."
        : refusalWords[refusal].sentence(machine.name),
    ...(advice && { advice }),
  };
}

function adviceFor(
  refusal: Refusal,
  local: boolean,
  inLinuxOnWindows: boolean,
): string | undefined {
  switch (refusal) {
    case "stopped":
      return "The app connects when the server starts. A server that is updating its database also refuses connections until it finishes.";
    case "not-installed":
      if (!local) return "Install the server there. This app checks again every 5 minutes.";
      return inLinuxOnWindows
        ? "It runs your agents, in Linux on this computer. Install it there with one press."
        : "It runs your agents on this computer. Install it with one press.";
    case "server-old":
      return local ? undefined : "This app checks again every 5 minutes.";
    case "no-linux":
      return "Whaleshark's server runs in Linux, which Windows can run beside your other programs. Set it up, or add a connection to another computer.";
    case "no-systemd":
      return "The server needs systemd, the part of Linux that keeps programs running. It is turned off.";
    case "app-old":
    case "host-key-changed":
    case "host-key-unknown":
    case "not-let-in":
    case "pairing-ended":
    case "not-listed":
    case "off":
    case "offline":
    case "sign-in":
    case "unreachable":
      return undefined;
  }
}

export const toneDot: Record<ConnectionTone, string> = {
  sample: "bg-subtle",
  off: "bg-subtle",
  connected: "bg-done",
  trying: "bg-working",
  needs: "bg-appr-badge-fg",
  failed: "bg-error",
};

/** Which side to update when the majors differ: the one with the lower major. */
export function sideToUpdate(serverProtocol: number, appProtocol: number): "server" | "app" {
  return serverProtocol < appProtocol ? "server" : "app";
}

export function directorySummary(machine: import("../sessions").SourceMachine): Summary {
  if (!machine.active) return refused("off");
  const status = machine.connection;
  if (status.source === "sample") return { text: "Connected", tone: "connected" };
  if (status.state.state === "connected") {
    if (status.tooOld) return refused("server-old");
    if (!status.live) return { text: "Syncing", tone: "trying" };
  }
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
  "offline",
];
export function allSummary(machines: readonly import("../sessions").SourceMachine[]): Summary {
  let worst = severity.length;
  let summary = refused("off");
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
          ? refusalOf(status.state) === "offline"
            ? "offline"
            : status.state.state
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
