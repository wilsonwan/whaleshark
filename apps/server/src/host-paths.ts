import { MethodError } from "./method-error.ts";
import { errorCode, hostPathKind, networkPathError } from "@whaleshark/protocol";

export const nativePlatform = process.platform;

export function isLocalAbsolutePath(path: string, platform: NodeJS.Platform = nativePlatform) {
  return hostPathKind(path) === (platform === "win32" ? "drive" : "posix");
}

export function hostPathError(path: string, platform: NodeJS.Platform): string | undefined {
  if (path === "~" || path.startsWith("~/") || path.startsWith("~\\")) return undefined;
  const kind = hostPathKind(path);
  if (path.startsWith("\\\\") && kind !== "drive") return networkPathError;
  if (platform === "win32") {
    if (kind !== "drive") return "This computer uses Windows drive paths such as C:\\Code.";
  } else if (kind !== "posix") return "This computer uses POSIX paths starting with /.";
  return undefined;
}

export function localFolder(path: string, system: { windows: boolean }) {
  if (system.windows && hostPathError(path.replaceAll("/", "\\"), "win32") === networkPathError)
    throw new MethodError(
      errorCode.notAllowed,
      networkPathError + ". Choose a folder on a local drive.",
    );
  return path;
}
