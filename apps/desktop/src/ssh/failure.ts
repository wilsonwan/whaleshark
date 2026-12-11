import type { FailureOutcome } from "../server-state";
import { boundedMessage, lastLine } from "./text";

/** The exit code `ssh` gives when it failed itself, as opposed to the remote command. */
export const sshFailedExit = 255;
/** The exit code of a server's usage error, which an older server gives for `attach`. */
export const usageExit = 2;

export interface Classified {
  /** A fixed name for the log. It holds nothing `ssh` printed. */
  classification: string;
  outcome: FailureOutcome;
  /** True when `ssh` could not resolve or reach the host, so a tailnet hint may apply. */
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

/** The issue's table, in its order. The first row that matches decides. */
export const failureRows: readonly Row[] = [
  {
    classification: "host-key-changed",
    pattern: /REMOTE HOST IDENTIFICATION HAS CHANGED/,
    classify: needsPerson("host-key-changed"),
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

/**
  What an `ssh` that ended before the server answered means. The table applies only to `ssh`'s own
  failure, exit 255: any other code is the remote command's, whose output can say anything.
*/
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
