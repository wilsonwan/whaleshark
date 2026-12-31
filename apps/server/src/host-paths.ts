import { hostPathKind, networkPathError } from "@whaleshark/protocol";

export const nativePlatform = process.platform;

export function hostPathError(path: string, platform: NodeJS.Platform): string | undefined {
  if (path === "~" || path.startsWith("~/") || path.startsWith("~\\")) return undefined;
  const kind = hostPathKind(path);
  if (path.startsWith("\\\\") && kind !== "drive") return networkPathError;
  if (platform === "win32") {
    if (kind !== "drive") return "This computer uses Windows drive paths such as C:\\Code.";
  } else if (kind !== "posix") return "This computer uses POSIX paths starting with /.";
  return undefined;
}
