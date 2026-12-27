import type { FailureOutcome } from "../server-state";
import { boundedMessage, lastLine } from "./text";

/** `ssh` exits with this when it failed itself. Any other code is the remote command's. */
export const sshFailedExit = 255;
/** A server's usage error, which one that has no `attach` gives. */
export const usageExit = 2;

export interface Classified {
  /** Goes to the log, so it never holds what `ssh` printed. */
  classification: string;
  outcome: FailureOutcome;
  unreachable: boolean;
  /** Nothing at all answered, as when the computer is off. */
  isSilent?: boolean;
}

interface Row {
  classification: string;
  pattern: RegExp;
  classify(host: string, stderr: string): Omit<Classified, "classification">;
}

const needsPerson =
  (reason: "auth" | "host-key-unknown" | "host-key-changed") =>
  (_host: string, stderr: string) => ({
    outcome: {
      state: "needs-person" as const,
      reason,
      message: boundedMessage(stderr),
    },
    unreachable: false,
  });

/** `ssh` lists the ways to sign in that the computer still offers, last of all. */
function takesOnlyKeys(stderr: string): boolean {
  const offered = [...stderr.matchAll(/Permission denied \(([a-z0-9,@.-]+)\)/g)].at(-1)?.[1];
  const ways = offered?.split(",") ?? [];
  return (
    ways.includes("publickey") &&
    !ways.some((way) => way === "password" || way === "keyboard-interactive")
  );
}

const unreachable = (phrase: string) => () => ({
  outcome: { state: "unavailable" as const, message: phrase },
  unreachable: true,
});

/** A computer that is on refuses at least, and one that takes the connection is only slow. */
const silent = (phrase: string) => (_host: string, stderr: string) => ({
  ...unreachable(phrase)(),
  isSilent: !/banner exchange|Connection refused/.test(stderr),
});

const failureRows: readonly Row[] = [
  {
    classification: "host-key-changed",
    pattern: /REMOTE HOST IDENTIFICATION HAS CHANGED/,
    classify: (host, stderr) => {
      const fingerprint = /sent by the remote host is\s+(SHA256:[A-Za-z0-9+/]+)(?=\.?\s|\.?$)/.exec(
        stderr,
      )?.[1];
      return {
        unreachable: false,
        outcome: {
          state: "needs-person",
          reason: "host-key-changed",
          message: [
            `The host key of ${host} has changed. Someone may be intercepting the connection, or the computer was reinstalled. Whaleshark will not connect to it.`,
            fingerprint && boundedMessage(fingerprint),
            "If you know why it changed, check the host and port and remove the old key from your known_hosts file in a terminal, then try again.",
          ]
            .filter(Boolean)
            .join("\n"),
        },
      };
    },
  },
  {
    classification: "host-key-unknown",
    pattern: /Host key verification failed|No .* host key is known/,
    classify: needsPerson("host-key-unknown"),
  },
  {
    classification: "auth",
    pattern: /Permission denied|Too many authentication failures/,
    classify: (host, stderr) => {
      const refused = needsPerson("auth")(host, stderr);
      return takesOnlyKeys(stderr)
        ? { ...refused, outcome: { ...refused.outcome, keysOnly: true } }
        : refused;
    },
  },
  {
    classification: "cannot-resolve",
    pattern: /Could not resolve hostname/,
    classify: (host) => ({
      outcome: { state: "unavailable", message: `Cannot find ${host}` },
      unreachable: true,
      // A computer itself answers for its name under `local`.
      isSilent: /\.local$/i.test(host),
    }),
  },
  {
    classification: "connection-refused",
    pattern: /Connection refused/,
    classify: unreachable("Connection refused"),
  },
  {
    classification: "connection-timed-out",
    pattern: /Connection timed out/,
    classify: silent("Connection timed out"),
  },
  {
    classification: "no-route",
    pattern: /No route to host/,
    classify: silent("No route to host"),
  },
  {
    classification: "network-unreachable",
    pattern: /Network is unreachable/,
    classify: unreachable("Network is unreachable"),
  },
  {
    classification: "operation-timed-out",
    pattern: /Operation timed out/,
    classify: silent("Operation timed out"),
  },
];

const otherKey = (name: string): Classified => ({
  classification: "host-key-changed",
  unreachable: false,
  outcome: {
    state: "needs-person",
    reason: "host-key-changed",
    message: `Another computer than ${name} answered, or ${name} was set up anew. Whaleshark will not connect to it.\nIf you know why, remove this connection and connect to ${name} again.`,
  },
});

/** The computer at an address the person signs in to by hand is not the one on their list. */
export const notTheListedOne = (name: string) => ({
  state: "needs-person" as const,
  reason: "not-listed" as const,
  message: `The key that this computer shows is not the one on your list for ${name}. It can be another computer, or ${name} was set up anew. Whaleshark will not connect to it.`,
});

/** `pinned` is the name of a computer whose host keys the connection came with. */
export function classifyFailure(
  stderr: string,
  exitCode: number | null,
  host: string,
  pinned?: string,
): Classified {
  if (exitCode === sshFailedExit) {
    if (
      pinned !== undefined &&
      /REMOTE HOST IDENTIFICATION HAS CHANGED|Host key verification failed|No .* host key is known/.test(
        stderr,
      )
    )
      return otherKey(pinned);
    for (const row of failureRows) {
      if (row.pattern.test(stderr))
        return { classification: row.classification, ...row.classify(host, stderr) };
    }
  }
  const line = lastLine(stderr);
  return {
    classification: "other",
    outcome: {
      state: "unavailable",
      message:
        line === ""
          ? `The connection ended before the server answered (exit ${exitCode ?? "none"}).`
          : line,
    },
    unreachable: false,
  };
}
