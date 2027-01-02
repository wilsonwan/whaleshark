import { basename, isAbsolute, win32 } from "node:path";
import {
  agentSetupSchema,
  errorCode,
  maxAgentTextLength,
  setupCommandSchema,
  type AgentState,
  type ParsedParams,
} from "@whaleshark/protocol";
import type { AgentAdapter, AgentInstall } from "../adapter.ts";
import type { AgentEnvironment } from "../agent-environment.ts";
import { cutString } from "../item-size.ts";
import { MethodError } from "../method-error.ts";

type Setup = NonNullable<AgentAdapter["setup"]>;
type Program = { command: string; args: readonly string[]; env?: AgentInstall["env"] };

const placeholder = "{provider}";

export function setupMessage(name: string, before: string, after: string) {
  return before + cutString(name, maxAgentTextLength - before.length - after.length) + after;
}

function usable(program: Program, args: readonly string[], windows = false) {
  const absolute = windows ? win32.isAbsolute(program.command) : isAbsolute(program.command);
  return absolute && args.indexOf(placeholder) === args.lastIndexOf(placeholder);
}

function display(program: Program, args: readonly string[], windows = false) {
  const name = windows
    ? win32.basename(program.command).replace(/\.(?:exe|cmd|bat|com)$/i, "")
    : basename(program.command);
  const prefix = [name, ...program.args].join(" ");
  return [cutString(prefix, 400), ...args].join(" ");
}

/** What installs the agent on this kind of server, or undefined when there is only documentation. */
function installer(install: AgentInstall | undefined, windows: boolean) {
  if (windows) return install?.windows;
  return install?.command ? { command: install.command, env: install.env } : undefined;
}

/** The installed agent and the arguments that update it, or undefined when it is to be installed. */
function updater(setup: Setup, program: Program | undefined, state: AgentState, windows: boolean) {
  const args = installer(setup.install, windows) && setup.install?.update;
  return state !== "missing" && program && args && usable(program, args, windows)
    ? { program, args }
    : undefined;
}

export function setupOffer(
  setup: Setup,
  env: AgentEnvironment,
  state: AgentState,
  checked?: Program,
  windows = false,
) {
  const { install, signIn } = setup;
  const program = signIn?.program(env);
  const update = updater(setup, checked ?? program, state, windows);
  return agentSetupSchema.parse({
    install: install
      ? {
          command: update
            ? display(update.program, update.args, windows)
            : (installer(install, windows)?.command ?? null),
          docs: install.docs,
          ...(!windows && install.preparation && { preparation: install.preparation }),
          unattended: true,
        }
      : null,
    signIn:
      signIn && program && usable(program, signIn.args)
        ? {
            command: display(
              program,
              signIn.args.map((arg) => (arg === placeholder ? "<provider>" : arg)),
            ),
            docs: install?.docs ?? null,
            provider: signIn.args.includes(placeholder),
            steps: true,
            ...(signIn.commonProviders && { commonProviders: signIn.commonProviders }),
            ...(signIn.providers &&
              signIn.apiKeyArgs && {
                providerMethods: {
                  canAdd: signIn.providers.canAdd,
                  apiKeyCommand: display(
                    program,
                    signIn.apiKeyArgs.map((arg) => (arg === placeholder ? "<provider>" : arg)),
                  ),
                },
              }),
          }
        : null,
  });
}

export function unsupported(action: "install" | "signIn") {
  return new MethodError(
    errorCode.unsupported,
    action === "install"
      ? "Whaleshark cannot install this agent."
      : "Whaleshark cannot sign in to this agent.",
  );
}

const piped = /^curl -fsSL (https?:\/\/[\w./:-]+) \| (bash|sh)$/;

/** The same as `command`, except that the downloaded script finds its input at its end. */
function withoutInput(command: string) {
  const [, address, shell] = piped.exec(command) ?? [];
  if (!address) return command;
  return `script=$(mktemp -d)
trap 'rm -rf "$script"' EXIT
curl -fsSL --connect-timeout 20 ${address} -o "$script/install"
${shell} "$script/install"`;
}

const quoted = (word: string) => `'${word.replaceAll("'", "''")}'`;

/** Windows PowerShell runs the line. It shows no progress bar, and fails when the line does. */
function windowsInstallProgram(
  own: NonNullable<AgentInstall["windows"]>,
  update: ReturnType<typeof updater>,
): Program {
  const run = update
    ? "& " + [update.program.command, ...update.program.args, ...update.args].map(quoted).join(" ")
    : (own.before ? own.before + "\n" : "") + own.command;
  return {
    command: windowsPowerShell,
    args: [
      "-NoLogo",
      "-NoProfile",
      "-NonInteractive",
      "-ExecutionPolicy",
      "Bypass",
      "-Command",
      `$ErrorActionPreference = 'Stop'\n$ProgressPreference = 'SilentlyContinue'\n${run}\nif ($LASTEXITCODE) { exit $LASTEXITCODE }`,
    ],
    env: update ? undefined : own.env,
  };
}

export const windowsPowerShell = "powershell.exe";

function installProgram(
  setup: Setup,
  install: AgentInstall,
  own: NonNullable<ReturnType<typeof installer>>,
  program: Program | undefined,
  state: AgentState,
  windows: boolean,
): Program {
  const update = updater(setup, program, state, windows);
  if (windows) return windowsInstallProgram(own, update);
  const run = update ? 'exec "$@"' : withoutInput(own.command);
  return {
    command: "bash",
    args: [
      "-c",
      `set -eo pipefail\n${install.before ?? ""}${run}`,
      "install",
      ...(update ? [update.program.command, ...update.program.args, ...update.args] : []),
    ],
    env: update ? undefined : own.env,
  };
}

export function setupProgram(
  adapter: AgentAdapter,
  { action, provider, apiKey }: ParsedParams<"agents.setupStart">,
  env: AgentEnvironment,
  state: AgentState,
  checked?: Program,
  windows = false,
): Program {
  const setup = adapter.setup ?? {};
  const signIn = action === "signIn" && setup.signIn;
  if (apiKey && (!signIn || !signIn.apiKeyArgs)) throw unsupported(action);
  const needsProvider = signIn && signIn.args.includes(placeholder);
  if (
    needsProvider
      ? !provider || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(provider)
      : provider !== undefined
  )
    throw new MethodError(errorCode.invalidParams, "Name the provider to sign in to.");

  const install = setup.install;
  if (install && !agentSetupSchema.safeParse({ install, signIn: null }).success)
    throw unsupported(action);
  const own = action === "install" ? installer(install, windows) : undefined;
  if (install && own)
    return installProgram(
      setup,
      install,
      own,
      checked ?? (state === "missing" ? undefined : setup.signIn?.program(env)),
      state,
      windows,
    );
  if (!signIn) throw unsupported(action);
  const program = signIn.program(env);
  if (!program)
    throw new MethodError(
      errorCode.agentUnavailable,
      setupMessage(adapter.name, "Install ", " first."),
    );
  const template = apiKey ? signIn.apiKeyArgs! : signIn.args;
  const args = template.map((arg) => (arg === placeholder ? provider! : arg));
  if (
    !usable(program, template) ||
    !setupCommandSchema.safeParse(display(program, template)).success ||
    !setupCommandSchema.safeParse(display(program, args)).success
  )
    throw unsupported(action);
  return { command: program.command, args: [...program.args, ...args] };
}

export function setupEnvironment(env: AgentEnvironment, home: string) {
  const kept: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    if (
      !/^(?:WHALESHARK|BASH_ENV$|ENV$)|(?:PASSWORD|PASSWD|PASSPHRASE|TOKEN|SECRET|API_KEY|SESSION_ID)/i.test(
        key,
      )
    )
      kept[key] = value;
  }
  return { ...kept, HOME: home, TERM: "xterm-256color" };
}

/**
 * Has no terminal, no way to ask for a password in a window, and a shell that installers can name.
 * On Windows there is no such shell to name.
 */
export function installEnvironment(
  env: AgentEnvironment,
  home: string,
  own: AgentInstall["env"] = {},
  windows = false,
) {
  const kept: Record<string, string> = setupEnvironment(env, home);
  for (const key of ["SUDO_ASKPASS", "SSH_ASKPASS", "GIT_ASKPASS"]) delete kept[key];
  return {
    ...(!windows && { SHELL: "/bin/sh" }),
    ...kept,
    TERM: "dumb",
    NO_COLOR: "1",
    GIT_TERMINAL_PROMPT: "0",
    ...own,
  };
}
