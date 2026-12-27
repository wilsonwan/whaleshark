import type { ChildProcess } from "node:child_process";
import type { AttemptKind } from "../server-connection";
import type { FailureOutcome } from "../server-state";
import type { Askpass } from "./command";
import type { SignIn } from "./askpass-server";
import type { PlacedWay } from "../../../../packages/ways/src/ways";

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
  /** Nothing at all answered, as when the computer is off. */
  isSilent?: boolean;
}

export interface OpenOptions {
  kind: AttemptKind;
  /** The person is there to answer a question while the command starts. */
  person: boolean;
  /** Runs beside the link that is up, or the sign-in that is kept, where the program can do that. */
  shared: boolean;
  /** Runs the command as the administrator there, where the program can do that unasked. */
  root?: boolean;
  linuxSystem?: string;
  /** Lets the hub lead to the computer, which did not answer at its address. */
  throughHub?: boolean;
  /** Goes to an address that the server told, and lets the person be asked nothing there. */
  way?: PlacedWay;
}

/** What an attempt can try, when the server told of other addresses of its computer. */
export interface Ways {
  /** The one that worked last goes first. Undefined is the way of the connection itself. */
  order: readonly (PlacedWay | undefined)[];
  /** The id of the server that has to answer at a learned address. */
  server: string;
}

/** How a command is run on a computer. Everything after that is the same for each. */
export interface Transport {
  /** Names the way in the log. */
  label: string;
  /** How long the server there may take to answer, in milliseconds, when not `statusDeadlineMs`. */
  answerMs?: number;
  open(purpose: Purpose, options: OpenOptions): Promise<Opened>;
  /** Asks the person to sign in while a command starts. Absent where nobody signs in. */
  signIn?(
    paused: (paused: boolean) => void,
    failed: (message: string, outcome?: FailureOutcome) => void,
  ): SignIn | undefined;
  /** Undefined when there is only the way of the connection itself. */
  ways?(): Ways | undefined;
  /** Another server answered there, so it is not tried again until another way worked. */
  refuse?(way: PlacedWay): void;
  startProblem(code: string | undefined): string;
  /** Why the server did not answer. */
  explain(printed: Printed, code: number | null): Promise<TransportFailure>;
  /** Whether nothing answered at the address of the computer, and the hub leads to it now. */
  hasHubWay?(printed: Printed, code: number | null): boolean;
  /** Why the computer itself refused through the hub. Undefined when the hub did not reach it. */
  explainThroughHub?(printed: Printed, code: number | null): TransportFailure | undefined;
  /** The computer answered, at a learned address or by the way that was opened last. */
  answered?(way?: PlacedWay): void;
  /** Why a setup script did not run, or undefined when the exit code is the script's own. */
  explainSetup(printed: Printed, code: number, started: boolean): string | undefined;
}
