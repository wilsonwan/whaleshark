import { randomUUID } from "node:crypto";
import {
  errorCode,
  gitHubLinkSchema,
  type ForgeSignInChange,
  type ParsedParams,
} from "@whaleshark/protocol";
import { setupEnvironment } from "./agent-setup/commands.ts";
import { SetupOutput } from "./agent-setup/output.ts";
import { SetupProcess } from "./agent-setup/process.ts";
import type { AgentEnvironment } from "./agent-environment.ts";
import type { Transfers } from "./connection.ts";
import type { GitHub } from "./forge-github.ts";
import { configFolders, diagnosticText } from "./forge-run.ts";
import type { ForgeRequest } from "./forge.ts";
import { MethodError } from "./method-error.ts";
import type { Call } from "./methods.ts";
import type { SessionClock } from "./timeline.ts";

const signInArgs = [
  "auth",
  "login",
  "--hostname",
  "github.com",
  "--git-protocol",
  "https",
  "--web",
] as const;
/** The scope `gh` itself adds in a terminal when Git gets the account too. */
const gitScopeArgs = ["--scopes", "workflow"] as const;
const gitArgs = ["auth", "setup-git", "--hostname", "github.com"] as const;

const signInLimitMs = 15 * 60_000;
const codeLimitMs = 30_000;
const gitLimitMs = 30_000;
const maxKeptText = 4096;

const noCode =
  "The GitHub CLI (gh) gave no one-time code. Run gh auth login in a terminal on this computer.";
const noStart = "Whaleshark could not start the GitHub CLI (gh).";
const noReason = "The GitHub CLI (gh) ended without giving a reason.";
const stillSignedOut = "The GitHub CLI (gh) ended, but GitHub is still not signed in.";

interface Options {
  gitHub: Pick<GitHub, "program" | "accountAfterSignIn">;
  request: () => ForgeRequest;
  clock: SessionClock;
  home: string;
  log: (line: string) => void;
}

interface Active {
  id: string;
  git: boolean;
  owner?: Pick<Call, "transfers" | "sendEvent">;
  process?: SetupProcess;
  codeTimer?: unknown;
  codeShown?: true;
  approved?: true;
}

interface Program {
  command: string;
  env: Record<string, string>;
}

/** Keeps the bus, which `gh` needs to reach the keyring. Without a screen it leaves the clipboard alone. */
function signInEnvironment(env: AgentEnvironment, home: string) {
  const kept: Record<string, string> = setupEnvironment(env, env.HOME ?? home);
  for (const name of ["DEBUG", "DISPLAY", "WAYLAND_DISPLAY"]) delete kept[name];
  return kept;
}

export class GitHubSignIn {
  #options: Options;
  #peers = new Set<Transfers>();
  #active?: Active;
  #closed = false;

  constructor(options: Options) {
    this.#options = options;
  }

  connect(peer: Transfers) {
    this.#peers.add(peer);
    return () => {
      this.#peers.delete(peer);
      const active = this.#active;
      if (active?.owner?.transfers !== peer) return;
      active.owner = undefined;
      if (!active.approved) active.process?.stop();
    };
  }

  async start({ git }: ParsedParams<"forge.signIn">, call: Call) {
    const { gitHub, request, home } = this.#options;
    this.#refuseSecond();
    const { command, env } = await gitHub.program(request());
    const variable = ["GH_TOKEN", "GITHUB_TOKEN"].find((name) => env[name]);
    if (variable)
      throw new MethodError(
        errorCode.notAllowed,
        `GitHub is used here with the token in ${variable}. Remove or renew that token instead.`,
      );
    if (this.#closed || !this.#peers.has(call.transfers))
      throw new MethodError(errorCode.notAllowed, "The connection has closed.");
    this.#refuseSecond();
    const active: Active = {
      id: randomUUID(),
      git,
      owner: call,
    };
    this.#active = active;
    call.afterReply(
      () => void this.#launch(active, { command, env: signInEnvironment(env, home) }),
    );
    return { run: active.id };
  }

  #refuseSecond() {
    if (this.#active)
      throw new MethodError(
        errorCode.setupBusy,
        "Somebody is already signing in to GitHub on this computer.",
      );
  }

  stop(id: string, call: Call) {
    const active = this.#active;
    if (active?.id !== id || active.owner?.transfers !== call.transfers)
      throw new MethodError(errorCode.notFound, "There is no such sign-in.");
    if (!active.approved) active.process?.stop();
    return {};
  }

  shutdown() {
    this.#closed = true;
    this.#options.clock.clearTimeout(this.#active?.codeTimer);
    this.#active?.process?.close();
    this.#active = undefined;
    this.#peers.clear();
  }

  async #launch(active: Active, program: Program) {
    if (this.#closed) return;
    if (!active.owner) {
      this.#active = undefined;
      return;
    }
    const { log } = this.#options;
    log(`Started GitHub sign-in ${active.id}`);
    let change: ForgeSignInChange;
    try {
      change = await this.#signIn(active, program);
    } catch (error) {
      change = {
        state: "failed",
        message: error instanceof MethodError ? error.message : noStart,
      };
    }
    if (this.#closed) return;
    this.#active = undefined;
    log(`Ended GitHub sign-in ${active.id} ${change.state}`);
    this.#send(active, change);
  }

  async #signIn(active: Active, program: Program): Promise<ForgeSignInChange> {
    const { clock, gitHub, request } = this.#options;
    let text = "";
    let codeMissed = false;
    const output = new SetupOutput(true, (more, link) => {
      text = (text + more).slice(-maxKeptText);
      const code = /\b[A-Z0-9]{4}-[A-Z0-9]{4}\b/.exec(text)?.[0];
      if (active.codeShown || !code || !link || !gitHubLinkSchema.safeParse(link).success) return;
      active.codeShown = true;
      clock.clearTimeout(active.codeTimer);
      this.#send(active, { state: "waiting", code, link });
    });
    active.codeTimer = clock.setTimeout(() => {
      codeMissed = true;
      active.process?.stop();
    }, codeLimitMs);
    const args = active.git ? [...signInArgs, ...gitScopeArgs] : signInArgs;
    const { exitCode, outcome } = await this.#run(active, program, args, signInLimitMs, (more) =>
      output.push(more),
    ).finally(() => clock.clearTimeout(active.codeTimer));
    if (codeMissed) return { state: "failed", message: noCode };
    if (outcome) return { state: outcome };
    if (exitCode !== 0)
      return {
        state: "failed",
        message: diagnosticText(text, configFolders(program.env), noReason),
      };
    active.approved = true;
    const git = active.git ? await this.#setUpGit(active, program) : "left-alone";
    const account = await gitHub.accountAfterSignIn(request());
    return account.state === "signed-in"
      ? { state: "signed-in", login: account.login, git }
      : { state: "failed", message: stillSignedOut };
  }

  async #setUpGit(active: Active, program: Program) {
    try {
      const { exitCode } = await this.#run(active, program, gitArgs, gitLimitMs, () => {});
      return exitCode === 0 ? "set-up" : "failed";
    } catch {
      return "failed";
    }
  }

  #run(
    active: Active,
    { command, env }: Program,
    args: readonly string[],
    limitMs: number,
    onText: (text: string) => void,
  ) {
    const { clock } = this.#options;
    return new Promise<{ exitCode: number | null; outcome: SetupProcess["outcome"] }>((resolve) => {
      const process = new SetupProcess({
        command,
        args,
        env,
        cwd: env.HOME,
        clock,
        limitMs,
        onText,
        onEnd: (exitCode) => resolve({ exitCode, outcome: process.outcome }),
      });
      active.process = process;
    });
  }

  #send({ id, owner }: Active, change: ForgeSignInChange) {
    owner?.sendEvent("forge.signInChanged", { run: id, change });
  }
}
