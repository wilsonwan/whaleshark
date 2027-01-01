import { readdirSync } from "node:fs";
import { win32 } from "node:path";
import {
  effectiveShell,
  errorCode,
  hostPathKey,
  realPathSchema,
  shellWarning,
  type WindowsShell,
  type WindowsShells,
  type InstalledShell,
} from "@whaleshark/protocol";
import { localWindowsFolder } from "../agent-program.ts";
import { MethodError } from "../method-error.ts";
import type { Programs } from "../program.ts";

export function preferredShell(system: Programs, userShell: () => string, line?: string) {
  if (system.windows) return "pwsh.exe";
  return line === undefined ? userShell() : "/bin/sh";
}

function packages(folder: string): string[] {
  try {
    return readdirSync(folder);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

export function discoverWindowsShells(
  system: Programs,
  env: NodeJS.ProcessEnv,
  choice: WindowsShell,
  list: (folder: string) => string[] = packages,
): WindowsShells {
  const path = system.folders(env, "terminal").filter(localWindowsFolder);
  const variable = (key: string) => system.variable(env, key);
  function find(name: string, folders: string[]) {
    const seen = new Set<string>();
    for (const folder of folders) {
      const key = hostPathKey(folder);
      if (seen.has(key) || !realPathSchema.safeParse(win32.join(folder, name)).success) continue;
      seen.add(key);
      const found = system.find(name, env, "terminal", [folder]);
      if (found) return found;
    }
    return null;
  }
  const modern = [...path];
  for (const folder of ["ProgramFiles", "ProgramW6432", "ProgramFiles(x86)"]
    .map(variable)
    .filter(localWindowsFolder))
    modern.push(win32.join(folder, "PowerShell", "7"));
  const local = variable("LOCALAPPDATA");
  if (localWindowsFolder(local))
    modern.push(
      win32.join(local, "Microsoft", "WindowsApps"),
      win32.join(local, "Microsoft", "WinGet", "Links"),
      win32.join(local, "Programs", "PowerShell", "7"),
      win32.join(local, "PowerShell", "7"),
      win32.join(local, "Microsoft", "PowerShell", "7"),
      win32.join(local, "Microsoft", "PowerShell"),
    );
  let pwsh = find("pwsh.exe", modern);
  if (!pwsh && localWindowsFolder(local)) {
    const folder = win32.join(local, "Microsoft", "WinGet", "Packages");
    const candidates = list(folder)
      .filter((name) => /^Microsoft\.PowerShell_[\w.-]+$/i.test(name))
      .sort()
      .map((name) => win32.join(folder, name));
    pwsh = find("pwsh.exe", candidates);
  }
  const root = variable("SystemRoot");
  const classic = [...path];
  if (localWindowsFolder(root))
    classic.push(win32.join(root, "System32", "WindowsPowerShell", "v1.0"));
  const powershell = find("powershell.exe", classic);
  let bash: string | null = null;
  for (const folder of path) {
    const bin = win32.normalize(folder);
    if (!/^(cmd|bin)$/i.test(win32.basename(bin)) || !find("git.exe", [bin])) continue;
    let git = win32.dirname(bin);
    if (/^bin$/i.test(win32.basename(bin)) && /^mingw64$/i.test(win32.basename(git)))
      git = win32.dirname(git);
    bash = find("bash.exe", [win32.join(git, "bin"), win32.join(git, "usr", "bin")]);
    if (bash) break;
  }
  const paths = { pwsh, powershell, "git-bash": bash };
  return { ...paths, effective: effectiveShell(choice, paths) };
}

export function windowsLaunch(choice: WindowsShell, shells: WindowsShells) {
  const warning = shellWarning(choice, shells);
  const windowsShell = shells.effective;
  if (!windowsShell)
    throw new MethodError(
      errorCode.internal,
      warning ??
        "Automatic cannot find a shell. Install PowerShell or choose an installed shell in Settings.",
    );
  return { shell: shells[windowsShell]!, windowsShell, warning };
}

function legacyPowerShell(system: Programs, env: NodeJS.ProcessEnv) {
  const shells = discoverWindowsShells(system, env, "auto");
  if (!shells.effective)
    throw new MethodError(
      errorCode.internal,
      "PowerShell could not be found. Looked for pwsh.exe and powershell.exe.",
    );
  return shells[shells.effective];
}

export function terminalShell(
  system: Programs,
  env: NodeJS.ProcessEnv,
  shell: string,
  line?: string,
  selected?: InstalledShell,
) {
  if (system.windows && selected !== "git-bash" && line?.startsWith("#!"))
    throw new MethodError(
      errorCode.unsupported,
      "Windows cannot run a script beginning with #! here. Enter a PowerShell command instead.",
    );
  const executable = system.windows
    ? selected
      ? shell
      : legacyPowerShell(system, env)
    : system.find(
        preferredShell(system, () => shell, line),
        env,
        "terminal",
      );
  if (!executable) throw new MethodError(errorCode.internal, "The shell could not be started.");
  if (line === undefined) return { executable, args: selected === "git-bash" ? ["-i"] : [] };
  if (!system.windows || selected === "git-bash") return { executable, args: ["-c", line] };
  const encoded = Buffer.from(line, "utf16le").toString("base64");
  return { executable, args: ["-NoLogo", "-NoProfile", "-EncodedCommand", encoded] };
}
