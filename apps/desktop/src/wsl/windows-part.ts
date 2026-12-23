import { askScript, permissionRefused, runPowerShell, type PowerShellOptions } from "./powershell";

/** Microsoft's installer of WSL. The size and the checksum are those GitHub lists for the file. */
export const wslInstaller = {
  url: "https://github.com/microsoft/WSL/releases/download/3.0.5/wsl.3.0.5.0.x64.msi",
  size: 367_788_032,
  sha256: "2313efc5873e3f8552f42e77f950fabd913c0289078fa89d2100f3421a525eaa",
};

/** Exit codes of `elevatedScript` and of the PowerShell that asks for permission. */
export const elevated = {
  done: 0,
  /** Also what `msiexec` and `dism` end with then. */
  restart: 3010,
  refused: permissionRefused,
  changedFile: 10,
  installer: 11,
  feature: 12,
} as const;

/**
 * Runs as the administrator of Windows. The file is copied to where only an administrator writes
 * before it is checked, so nothing can change it in between. It needs no PowerShell module, which
 * a changed module path could replace or hide.
 */
export function elevatedScript(installer: string | undefined): string {
  const path = Buffer.from(installer ?? "", "utf8").toString("base64");
  return `$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$system = [Environment]::SystemDirectory
$restart = $false
function Run($program, $words) {
  $start = New-Object System.Diagnostics.ProcessStartInfo
  $start.FileName = [IO.Path]::Combine($system, $program)
  $start.Arguments = $words
  $start.UseShellExecute = $false
  $start.CreateNoWindow = $true
  $process = [System.Diagnostics.Process]::Start($start)
  $process.WaitForExit()
  $process.ExitCode
}
$source = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${path}'))
if ($source) {
  $folder = [IO.Path]::Combine([Environment]::GetFolderPath('ProgramFiles'), 'Whaleshark-' + [Guid]::NewGuid())
  [void][IO.Directory]::CreateDirectory($folder)
  try {
    $file = [IO.Path]::Combine($folder, 'wsl.msi')
    [IO.File]::Copy($source, $file)
    $stream = [IO.File]::OpenRead($file)
    try { $hash = [Security.Cryptography.SHA256]::Create().ComputeHash($stream) } finally { $stream.Close() }
    if ([BitConverter]::ToString($hash).Replace('-', '') -ne '${wslInstaller.sha256}') { exit ${elevated.changedFile} }
    $code = Run 'msiexec.exe' ('/i "' + $file + '" /qn /norestart')
    if ($code -eq ${elevated.restart}) { $restart = $true } elseif ($code -ne 0) { exit ${elevated.installer} }
  } finally { [IO.Directory]::Delete($folder, $true) }
}
$code = Run 'dism.exe' '/online /enable-feature /featurename:VirtualMachinePlatform /all /norestart /quiet'
if ($code -eq ${elevated.restart}) { $restart = $true } elseif ($code -ne 0) { exit ${elevated.feature} }
if ($restart) { exit ${elevated.restart} }
exit 0
`;
}

const factsScript = `$ErrorActionPreference = 'Stop'
$computer = Get-CimInstance Win32_ComputerSystem
$processor = Get-CimInstance Win32_Processor | Select-Object -First 1
[Console]::WriteLine("$($computer.HypervisorPresent) $($processor.VirtualizationFirmwareEnabled)")
`;

/**
 * Whether the computer's firmware has virtualisation off. While a hypervisor runs, the firmware's
 * own answer means nothing. Undefined when Windows did not say.
 */
export async function virtualisationOff(options: PowerShellOptions): Promise<boolean | undefined> {
  const facts = /^(True|False) (True|False)\s*$/.exec(
    (await runPowerShell(factsScript, 60_000, options))?.output ?? "",
  );
  return facts ? facts[1] === "False" && facts[2] === "False" : undefined;
}

export async function installWindowsPart(
  installer: string | undefined,
  options: PowerShellOptions,
) {
  return (await runPowerShell(askScript(elevatedScript(installer)), 1_800_000, options))?.exitCode;
}
