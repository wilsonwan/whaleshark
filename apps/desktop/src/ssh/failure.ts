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

const unreachable = (phrase: string) => () => ({
  outcome: { state: "unavailable" as const, message: phrase },
  unreachable: true,
});

export const failureRows: readonly Row[] = [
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
            `The host key of ${host} has changed. Someone may be intercepting the connection, or the machine was reinstalled. Whaleshark will not connect to it.`,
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
    classify: needsPerson("auth"),
  },
  {
    classification: "cannot-resolve",
    pattern: /Could not resolve hostname/,
    classify: (host) => ({
      outcome: { state: "unavailable", message: `Cannot find ${host}` },
      unreachable: true,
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
    classify: unreachable("Connection timed out"),
  },
  {
    classification: "no-route",
    pattern: /No route to host/,
    classify: unreachable("No route to host"),
  },
  {
    classification: "network-unreachable",
    pattern: /Network is unreachable/,
    classify: unreachable("Network is unreachable"),
  },
  {
    classification: "operation-timed-out",
    pattern: /Operation timed out/,
    classify: unreachable("Operation timed out"),
  },
];

export function classifyFailure(stderr: string, exitCode: number | null, host: string): Classified {
  if (exitCode === sshFailedExit) {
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
