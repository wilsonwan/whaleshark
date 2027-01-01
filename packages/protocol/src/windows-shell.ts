import { z } from "zod";
import { hostPathKind } from "./host-paths.ts";
import { realPathSchema } from "./paths.ts";

export const installedShellSchema = z.enum(["pwsh", "powershell", "git-bash"]);
export const windowsShellSchema = z.enum(["auto", ...installedShellSchema.options]);
export type InstalledShell = z.infer<typeof installedShellSchema>;
export type WindowsShell = z.infer<typeof windowsShellSchema>;

const executable = realPathSchema
  .refine((path) => hostPathKind(path) === "drive" && !path.includes("\0"))
  .nullable();
export const windowsShellsSchema = z.object({
  pwsh: executable,
  powershell: executable,
  "git-bash": executable,
  effective: installedShellSchema.nullable(),
});
export type WindowsShells = z.infer<typeof windowsShellsSchema>;

export const shellLabels: Record<WindowsShell, string> = {
  auto: "Automatic",
  pwsh: "PowerShell 7",
  powershell: "Windows PowerShell",
  "git-bash": "Git Bash",
};

export function automaticShell(paths: Omit<WindowsShells, "effective">): InstalledShell | null {
  return paths.pwsh ? "pwsh" : paths.powershell ? "powershell" : null;
}

export function effectiveShell(
  choice: WindowsShell,
  paths: Omit<WindowsShells, "effective">,
): InstalledShell | null {
  return choice !== "auto" && paths[choice] ? choice : automaticShell(paths);
}

export function shellWarning(choice: WindowsShell, shells: WindowsShells) {
  if (choice === "auto" || shells[choice]) return;
  const fallback = shells.effective
    ? "Using Automatic (" + shellLabels[shells.effective] + ")."
    : "Automatic cannot find a shell.";
  return shellLabels[choice] + " is no longer installed. " + fallback;
}
