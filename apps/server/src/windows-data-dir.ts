import { realpathSync } from "node:fs";
import { win32 } from "node:path";
import { execProgram } from "./program-exec.ts";
import type { Programs } from "./program.ts";

const setup = String.raw`$ErrorActionPreference = 'Stop'
$path = $env:WHALESHARK_DATA_DIR
$drivePath = $path
if ($path.StartsWith('\\?\')) { $drivePath = $path.Substring(4) }
if ([IO.DriveInfo]::new($drivePath).DriveType -eq [IO.DriveType]::Network) {
  throw 'Network drive'
}
$user = [Security.Principal.WindowsIdentity]::GetCurrent().User`;

const create = `${setup}
$security = [Security.AccessControl.DirectorySecurity]::new()
$security.SetOwner($user)
$security.SetAccessRuleProtection($true, $false)
$security.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new(
  $user, 'FullControl', 'ContainerInherit, ObjectInherit', 'None', 'Allow'
))
[void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($path))
[void][IO.Directory]::CreateDirectory($path, $security)`;

const read = `${setup}
try {
  $attributes = [IO.File]::GetAttributes($path)
} catch [IO.FileNotFoundException], [IO.DirectoryNotFoundException] {
  @{ kind = 'missing' } | ConvertTo-Json -Compress
  return
}
if ($attributes -band [IO.FileAttributes]::ReparsePoint) {
  @{ kind = 'link' } | ConvertTo-Json -Compress
  return
}
if (!($attributes -band [IO.FileAttributes]::Directory)) {
  @{ kind = 'file' } | ConvertTo-Json -Compress
  return
}
$security = [IO.Directory]::GetAccessControl($path)
$descriptor = [Security.AccessControl.RawSecurityDescriptor]::new(
  $security.GetSecurityDescriptorBinaryForm(), 0
)
@{
  kind = 'folder'
  sid = $user.Value
  owner = $descriptor.Owner.Value
  protected = $security.AreAccessRulesProtected
  rules = @(foreach ($ace in $descriptor.DiscretionaryAcl) {
    @{
      sid = $ace.SecurityIdentifier.Value
      allow = $ace.AceType -eq [Security.AccessControl.AceType]::AccessAllowed
      fullControl = $ace.AccessMask -eq [int][Security.AccessControl.FileSystemRights]::FullControl
      flags = [int]$ace.AceFlags
    }
  })
} | ConvertTo-Json -Depth 4 -Compress`;

export function windowsDataDir(system: Programs) {
  function run(path: string, script: string) {
    const env = system.environment(process.env, { WHALESHARK_DATA_DIR: path });
    const root = system.variable(env, "SystemRoot");
    if (!root || !/^[a-z]:[\\/]/i.test(root)) throw new Error("Missing Windows system root");
    const exe = win32.join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
    const start = system.start(exe, ["-NoProfile", "-NonInteractive", "-Command", script], env);
    return new Promise<string>((resolve, reject) => {
      execProgram(
        system,
        start,
        { env, timeout: 10_000, killSignal: "SIGKILL", maxBuffer: 64 * 1024 },
        (error, stdout) => {
          if (error) reject(error);
          else resolve(stdout);
        },
      );
    });
  }
  return {
    read: (path: string) => run(path, read),
    create: async (path: string) => {
      await run(path, create);
    },
    realpath: (path: string) => realpathSync.native(path),
  };
}
