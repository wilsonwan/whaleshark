import { parseVersion } from "@whaleshark/protocol";
export interface SetupReport {
  current: string | null;
  previous?: string;
  version?: string;
  size?: number;
  unsupported?: string;
  missing?: string;
  /** What the app itself installs there before the server. */
  adds?: string[];
  system?: {
    os: string;
    arch: string;
    libc: string;
    systemd: boolean;
    linger: "yes" | "no" | "unknown";
    free: number;
    fetch: "curl" | "wget" | "none";
    tools: string[];
    /** A server is set up there as a service, also one that the app did not install. */
    service?: boolean;
    incomplete?: boolean;
  };
}
function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : undefined;
}

export function validVersion(value: unknown): value is string {
  return typeof value === "string" && value.length <= 64 && !!parseVersion(value);
}
export function textField(value: unknown, max = 4000): value is string {
  return (
    typeof value === "string" && value.length <= max && !/\p{Cc}/u.test(value.replaceAll("\n", ""))
  );
}
export function validReport(value: unknown): value is SetupReport {
  const info = record(value);
  if (
    !info ||
    (info.current !== null && !validVersion(info.current)) ||
    (info.previous !== undefined && !validVersion(info.previous)) ||
    (info.version !== undefined && !validVersion(info.version)) ||
    (info.size !== undefined &&
      (!Number.isSafeInteger(info.size) ||
        Number(info.size) < 1 ||
        Number(info.size) > 160 * 1024 * 1024)) ||
    (info.unsupported !== undefined && !textField(info.unsupported)) ||
    (info.missing !== undefined && !textField(info.missing)) ||
    (info.adds !== undefined &&
      !(
        Array.isArray(info.adds) &&
        info.adds.length <= 8 &&
        info.adds.every((item) => textField(item, 64))
      ))
  )
    return false;
  if (info.system === undefined) return true;
  const system = record(info.system);
  return (
    !!system &&
    textField(system.os, 256) &&
    textField(system.arch, 256) &&
    textField(system.libc, 256) &&
    typeof system.systemd === "boolean" &&
    (system.incomplete === undefined || typeof system.incomplete === "boolean") &&
    (system.service === undefined || typeof system.service === "boolean") &&
    (system.linger === "yes" || system.linger === "no" || system.linger === "unknown") &&
    (system.fetch === "curl" || system.fetch === "wget" || system.fetch === "none") &&
    Array.isArray(system.tools) &&
    system.tools.length <= 3 &&
    system.tools.every((tool) => tool === "sha256sum" || tool === "tar" || tool === "gzip") &&
    Number.isSafeInteger(system.free) &&
    Number(system.free) >= 0
  );
}
