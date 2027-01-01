import { basename, isAbsolute } from "node:path";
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

function usable(program: Program, args: readonly string[]) {
  return isAbsolute(program.command) && args.indexOf(placeholder) === args.lastIndexOf(placeholder);
}

function display(program: Program, args: readonly string[]) {
  const prefix = [basename(program.command), ...program.args].join(" ");
  return [cutString(prefix, 400), ...args].join(" ");
}

/** The installed agent and the arguments that update it, or undefined when it is to be installed. */
function updater(setup: Setup, program: Program | undefined, state: AgentState) {
  const args = setup.install?.command && setup.install.update;
  return state !== "missing" && program && args && usable(program, args)
    ? { program, args }
    : undefined;
}

export function setupOffer(
  setup: Setup,
  env: AgentEnvironment,
  state: AgentState,
  checked?: Program,
) {
  const { install, signIn } = setup;
  const program = signIn?.program(env);
  const update = updater(setup, checked ?? program, state);
  return agentSetupSchema.parse({
    install: install
      ? {
          command: update ? display(update.program, update.args) : install.command,
          docs: install.docs,
          ...(install.preparation && { preparation: install.preparation }),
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

function installProgram(
  setup: Setup,
  install: AgentInstall & { command: string },
  program: Program | undefined,
  state: AgentState,
): Program {
  const update = updater(setup, program, state);
  const run = update ? 'exec "$@"' : withoutInput(install.command);
  return {
    command: "bash",
    args: [
      "-c",
      `set -eo pipefail\n${install.before ?? ""}${run}`,
      "install",
      ...(update ? [update.program.command, ...update.program.args, ...update.args] : []),
    ],
    env: update ? undefined : install.env,
  };
}

export function setupProgram(
  adapter: AgentAdapter,
  { action, provider, apiKey }: ParsedParams<"agents.setupStart">,
  env: AgentEnvironment,
  state: AgentState,
  checked?: Program,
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
  if (action === "install" && install?.command)
    return installProgram(
      setup,
      { ...install, command: install.command },
      checked ?? (state === "missing" ? undefined : setup.signIn?.program(env)),
      state,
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

/** Has no terminal, no way to ask for a password in a window, and a shell that installers can name. */
export function installEnvironment(
  env: AgentEnvironment,
  home: string,
  own: AgentInstall["env"] = {},
) {
  const kept: Record<string, string> = setupEnvironment(env, home);
  for (const key of ["SUDO_ASKPASS", "SSH_ASKPASS", "GIT_ASKPASS"]) delete kept[key];
  return {
    SHELL: "/bin/sh",
    ...kept,
    TERM: "dumb",
    NO_COLOR: "1",
    GIT_TERMINAL_PROMPT: "0",
    ...own,
  };
}
