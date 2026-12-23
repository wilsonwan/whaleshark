import type { ChildProcess } from "node:child_process";
import type { FailureOutcome } from "../server-state";
import type { Askpass } from "./command";
import type { SignIn } from "./askpass-server";

/** What a command is for: talking to the server, or a setup script on standard input. */
export type Purpose = "attach" | "setup";

export type Opened =
  | {
      ok: true;
      /** A socket the program makes, which one that is killed leaves behind. */
      socket?: string;
      /** Throws when the program cannot be started. */
      start(askpass?: Askpass): ChildProcess;
    }
  | { ok: false; classification: string; outcome: FailureOutcome };

/** What the program printed before the command there answered. */
export interface Printed {
  stdout: Buffer;
  stderr: Buffer;
}

export interface TransportFailure {
  /** Goes to the log, so it never holds what the program printed. */
  classification: string;
  outcome: FailureOutcome;
}

/** How a command is run on a computer. Everything after that is the same for each. */
export interface Transport {
  /** Names the way in the log. */
  label: string;
  /** `shared` runs a setup script beside the link that is up, where the program can do that. */
  open(purpose: Purpose, options: { person: boolean; shared: boolean }): Promise<Opened>;
  /** Asks the person to sign in while a command starts. Absent where nobody signs in. */
  signIn?(
    paused: (paused: boolean) => void,
    failed: (message: string) => void,
  ): SignIn | undefined;
  startProblem(code: string | undefined): string;
  /** Why the server did not answer. */
  explain(printed: Printed, code: number | null): Promise<TransportFailure>;
  /** Why a setup script did not run, or undefined when the exit code is the script's own. */
  explainSetup(printed: Printed, code: number, person: boolean): string | undefined;
}
