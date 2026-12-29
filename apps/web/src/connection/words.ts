import type { ServerState } from "../desktop";
import { inSentence } from "../machines";

/** Why the app cannot use a computer, as a person needs to know it. */
export type Refusal =
  | "off"
  | "unreachable"
  | "offline"
  | "stopped"
  | "sign-in"
  | "not-let-in"
  | "pairing-ended"
  | "host-key-unknown"
  | "host-key-changed"
  | "not-listed"
  | "not-installed"
  | "server-old"
  | "app-old"
  | "no-linux"
  | "no-systemd";

interface RefusalWords {
  /** Under or beside the name of the computer. */
  short: string;
  sentence: (name: string) => string;
  /** What mends it. */
  button: string;
}

const tryAgain = "Try again";

/** The phone app says the same. `words-cases.json` holds both apps to it. */
export const refusalWords: Record<Refusal, RefusalWords> = {
  off: {
    short: "Not connected",
    sentence: (name) => `${name} is not connected.`,
    button: "Connect",
  },
  unreachable: {
    short: "Cannot be reached",
    sentence: (name) => `${name} cannot be reached.`,
    button: tryAgain,
  },
  offline: {
    short: "Offline",
    sentence: (name) => `${name} is offline.`,
    button: tryAgain,
  },
  stopped: {
    short: "The server is not running",
    sentence: (name) => `The server on ${inSentence(name)} is not running.`,
    button: tryAgain,
  },
  "sign-in": {
    short: "Needs you to sign in",
    sentence: (name) => `${name} needs you to sign in.`,
    button: "Sign in",
  },
  "not-let-in": {
    short: "Does not know this computer yet",
    sentence: (name) => `${name} does not know this computer yet.`,
    button: tryAgain,
  },
  "pairing-ended": {
    short: "Pairing ended",
    sentence: (name) => `Access to ${inSentence(name)} through this pairing has ended.`,
    button: tryAgain,
  },
  "host-key-unknown": {
    short: "Has a host key to check",
    sentence: (name) => `${name} has a host key to check.`,
    button: "Check",
  },
  "host-key-changed": {
    short: "The host key changed",
    sentence: (name) => `The host key of ${name} changed.`,
    button: tryAgain,
  },
  "not-listed": {
    short: "Not the computer on your list",
    sentence: (name) => `${name} is not the computer on your list.`,
    button: tryAgain,
  },
  "not-installed": {
    short: "Whaleshark is not installed",
    sentence: (name) => `Whaleshark is not installed on ${inSentence(name)}.`,
    button: tryAgain,
  },
  "server-old": {
    short: "The server needs an update",
    sentence: (name) => `The server on ${inSentence(name)} needs an update.`,
    button: tryAgain,
  },
  "app-old": {
    short: "This app needs an update",
    sentence: (name) => `This app is too old for the server on ${inSentence(name)}.`,
    button: tryAgain,
  },
  "no-linux": {
    short: "Linux is not set up",
    sentence: (name) => `${name} has no Linux yet.`,
    button: tryAgain,
  },
  "no-systemd": {
    short: "Linux needs one change",
    sentence: (name) => `Linux on ${inSentence(name)} needs one change.`,
    button: tryAgain,
  },
};

/** Undefined while nothing keeps the app from the computer, or while it still connects. */
export function refusalOf(state: ServerState): Refusal | undefined {
  switch (state.state) {
    case "no-machine":
    case "connecting":
    case "connected":
      return undefined;
    case "not-running":
      return "stopped";
    case "unavailable":
      return state.isOffline ? "offline" : "unreachable";
    case "incompatible":
      return state.serverProtocol < state.appProtocol ? "server-old" : "app-old";
    case "needs-person":
      if (state.pairingEnded) return "pairing-ended";
      if (state.reason === "auth") return state.keysOnly ? "not-let-in" : "sign-in";
      return state.reason;
    case "not-installed":
      if (state.reason === "missing") return "not-installed";
      return state.reason === "old" ? "server-old" : state.reason;
  }
}

/** What else there is to say after the sentence. The rest of what `ssh` printed is for the details. */
export function reasonOf(state: ServerState): string | null {
  if (state.state === "unavailable") return state.isOffline ? null : state.message;
  if (state.state !== "needs-person" || state.reason === "host-key-unknown") return null;
  const isPlainRefusal =
    state.reason === "auth" &&
    /Permission denied|Too many authentication failures/.test(state.message);
  return isPlainRefusal ? null : state.message;
}
