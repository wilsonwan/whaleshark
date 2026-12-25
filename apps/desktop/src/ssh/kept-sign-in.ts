import type { ChildProcess } from "node:child_process";

const killAfterMs = 2_000;

const runs = ({ exitCode, signalCode }: ChildProcess) => exitCode === null && signalCode === null;

/**
 * The `ssh` of a computer without a server, which the person signed in to. While it runs, every
 * other `ssh` to that computer goes through its control socket and needs no new sign-in.
 */
export class KeptSignIn {
  #child: ChildProcess | undefined;
  #gone: Promise<void> = Promise.resolve();

  get live(): boolean {
    return this.#child !== undefined && runs(this.#child);
  }

  keep(child: ChildProcess): void {
    this.#child = child;
    this.#gone = new Promise((resolve) => child.once("exit", () => resolve()));
  }

  /** Resolves once the `ssh` has exited, and its control socket with it. */
  end(): Promise<void> {
    const child = this.#child;
    this.#child = undefined;
    if (child && runs(child)) {
      child.kill("SIGTERM");
      const timer = setTimeout(() => runs(child) && child.kill("SIGKILL"), killAfterMs);
      void this.#gone.then(() => clearTimeout(timer));
    }
    return this.#gone;
  }
}
