import type { FailureOutcome } from "../server-state";
import { windowsProgram, type Platform } from "../platform";
import type { Spawn } from "../ssh/run-limited";
import { plainText } from "../ssh/text";
import type { Printed, Transport } from "../ssh/transport";
import { attachScript } from "./scripts";
import type { LinuxSystem } from "./systems";

/** Linux itself starts first, and the script then waits up to 20 seconds for the server. */
const answerMs = 60_000;

export const wslMissing =
  "Windows cannot find WSL, the part of it that runs Linux. Restart Windows, then try again.";

/** Reads fine through `--exec`: `wsl.exe` starts the program with these words, and no shell. */
export function wslArguments(system: string, script: string, root = false): string[] {
  return [
    "--distribution",
    system,
    ...(root ? ["--user", "root"] : []),
    "--cd",
    root ? "/" : "~",
    "--exec",
    "/bin/sh",
    "-c",
    script,
  ];
}

/** `wsl.exe` otherwise writes its own messages as UTF-16. An older one does so all the same. */
export const wslEnvironment = (env: NodeJS.ProcessEnv) => ({ ...env, WSL_UTF8: "1" });

/**
 * The code in a failure of `wsl.exe` itself, such as `Wsl/Service/WSL_E_DISTRO_NOT_FOUND`. The
 * text around it is in the language of Windows. Without its zero bytes, UTF-16 reads as ASCII.
 */
export function wslErrorCode({ stdout, stderr }: Printed): string | undefined {
  for (const bytes of [stdout, stderr]) {
    const text = bytes.toString("latin1").replaceAll("\0", "");
    const found = /\bWsl(?:\/[A-Za-z0-9_]{1,64}){1,8}/.exec(text);
    if (found) return found[0];
  }
}

/** `HCS_E_HYPERV_NOT_INSTALLED`, and what Windows answers while virtualisation is off. */
export const noVirtualisation =
  /HCS_E_HYPERV_NOT_INSTALLED|HCS_E_SERVICE_NOT_AVAILABLE|WSL_E_VIRTUAL_MACHINE_PLATFORM_REQUIRED|0x80370102|0x80370114/i;

/** A company can forbid WSL. */
export const noPermission = /ERROR_ACCESS_DISABLED_BY_POLICY/;

export function wslProblem(code: string, name: string): string {
  const system = plainText(name);
  if (/WSL_E_DISTRO_NOT_FOUND/.test(code))
    return `Windows no longer has the Linux system ${system}. Choose another one.`;
  if (/WSL_E_USER_NOT_FOUND/.test(code)) return `${system} has no such user.`;
  if (noPermission.test(code))
    return "The people who manage this computer do not allow Linux on it. Ask them to allow WSL, or connect to another computer.";
  if (noVirtualisation.test(code))
    return `Windows cannot start ${system}, because virtualisation is off on this computer. Turn it on in the computer's firmware (UEFI or BIOS), and turn on "Virtual Machine Platform" under "Turn Windows features on or off". Windows reported ${code}.`;
  return `Windows could not start ${system}. Restart Windows, then try again. Windows reported ${code}.`;
}

export interface WslTransportOptions {
  platform: Platform;
  env: NodeJS.ProcessEnv;
  spawn: Spawn;
  /** Read again for each command: a person can rename a system, or remove it. */
  system: (
    id?: string,
  ) => Promise<{ ok: true; system: LinuxSystem } | { ok: false; outcome: FailureOutcome }>;
  /** Answers a background attempt without starting Linux for it. */
  known: () => FailureOutcome | undefined;
}

export function wslTransport({
  platform,
  env,
  spawn,
  system,
  known,
}: WslTransportOptions): Transport {
  let name = "Linux";
  return {
    label: "WSL",
    answerMs,
    async open(purpose, { kind, root, linuxSystem }) {
      const answer = purpose === "attach" && kind === "background" ? known() : undefined;
      if (answer) return { ok: false, classification: "known", outcome: answer };
      const chosen = await system(linuxSystem);
      if (!chosen.ok) return { ok: false, classification: "system", outcome: chosen.outcome };
      const program = windowsProgram(env, "wsl.exe");
      if (!program)
        return {
          ok: false,
          classification: "wsl-missing",
          outcome: { state: "unavailable", message: wslMissing },
        };
      name = chosen.system.name;
      const args = wslArguments(name, purpose === "attach" ? attachScript : "exec sh -s", root);
      return {
        ok: true,
        start: () =>
          spawn(program, args, {
            ...platform.child,
            stdio: ["pipe", "pipe", "pipe"],
            env: wslEnvironment(env),
          }),
      };
    },
    startProblem: (code) =>
      code === "ENOENT" ? wslMissing : `Windows could not start WSL (${code ?? "unknown"}).`,
    async explain(printed, code) {
      const reason = wslErrorCode(printed);
      return {
        classification: reason ?? "other",
        outcome: {
          state: "unavailable",
          message: reason
            ? wslProblem(reason, name)
            : `${plainText(name)} ended before the server answered (exit code ${code ?? "unknown"}).`,
        },
      };
    },
    explainSetup(printed) {
      const reason = wslErrorCode(printed);
      return reason && wslProblem(reason, name);
    },
  };
}
