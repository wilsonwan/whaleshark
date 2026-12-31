import { win32 } from "node:path";
import { errorCode } from "@whaleshark/protocol";
import { MethodError } from "../method-error.ts";
import type { Programs } from "../program.ts";

export function preferredShell(system: Programs, userShell: () => string, line?: string) {
  if (system.windows) return "pwsh.exe";
  return line === undefined ? userShell() : "/bin/sh";
}

function windowsPowerShell(system: Programs, env: NodeJS.ProcessEnv) {
  const folders = system.folders(env, "terminal");
  const root = system.variable(env, "SystemRoot");
  if (root) folders.push(win32.join(root, "System32", "WindowsPowerShell", "v1.0"));
  return system.find("powershell.exe", env, "terminal", folders);
}

export function terminalShell(
  system: Programs,
  env: NodeJS.ProcessEnv,
  shell: string,
  line?: string,
) {
  if (system.windows && line?.startsWith("#!"))
    throw new MethodError(
      errorCode.unsupported,
      "Windows cannot run a script beginning with #! here. Enter a PowerShell command instead.",
    );
  const name = preferredShell(system, () => shell, line);
  const executable =
    system.find(name, env, "terminal") ??
    (system.windows ? windowsPowerShell(system, env) : undefined);
  if (!executable)
    throw new MethodError(
      errorCode.internal,
      system.windows
        ? "PowerShell could not be found. Looked for pwsh.exe and powershell.exe."
        : "The shell could not be started.",
    );
  if (line === undefined) return { executable, args: [] };
  if (!system.windows) return { executable, args: ["-c", line] };
  const encoded = Buffer.from(line, "utf16le").toString("base64");
  return { executable, args: ["-NoLogo", "-NoProfile", "-EncodedCommand", encoded] };
}
