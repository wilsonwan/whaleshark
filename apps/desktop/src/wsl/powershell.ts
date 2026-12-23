import { windowsProgram, type Platform } from "../platform";
import { runLimited, type Spawn } from "../ssh/run-limited";

/** Windows calls it this when the person says no to its question. */
export const permissionRefused = 1223;

const encoded = (script: string) => Buffer.from(script, "utf16le").toString("base64");
const powershell = ["-NoLogo", "-NoProfile", "-NonInteractive"];

/** Shows the question of Windows for permission, and gives the exit code of the script. */
export const askScript = (script: string) => `$ErrorActionPreference = 'Stop'
$shell = [IO.Path]::Combine([Environment]::SystemDirectory, 'WindowsPowerShell\\v1.0\\powershell.exe')
$start = New-Object System.Diagnostics.ProcessStartInfo
$start.FileName = $shell
$start.Arguments = '${powershell.join(" ")} -WindowStyle Hidden -EncodedCommand ${encoded(script)}'
$start.Verb = 'runas'
$start.UseShellExecute = $true
$start.WindowStyle = 'Hidden'
try { $process = [System.Diagnostics.Process]::Start($start) } catch { exit ${permissionRefused} }
$process.WaitForExit()
exit $process.ExitCode
`;

export interface PowerShellOptions {
  env: NodeJS.ProcessEnv;
  platform: Platform;
  spawn: Spawn;
}

/** The exit code, or undefined when PowerShell did not run to its end. */
export async function runPowerShell(
  script: string,
  timeoutMs: number,
  { env, platform, spawn }: PowerShellOptions,
) {
  const program = windowsProgram(env, "WindowsPowerShell", "v1.0", "powershell.exe");
  if (!program) return;
  const result = await runLimited(program, [...powershell, "-EncodedCommand", encoded(script)], {
    env,
    platform,
    spawn,
    timeoutMs,
    maxBytes: 64 * 1024,
    stdout: "complete",
  });
  return result.kind === "done" ? result : undefined;
}
