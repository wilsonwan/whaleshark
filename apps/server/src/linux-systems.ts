import { readFileSync } from "node:fs";

export function readLinuxRelease() {
  try {
    return readFileSync("/etc/os-release", "utf8");
  } catch {
    return "";
  }
}

export function linuxSystems(osRelease: string): string[] {
  const words = (name: string) =>
    new RegExp(`^${name}=["']?([^"'\n]*)`, "m").exec(osRelease)?.[1]?.split(" ") ?? [];
  return [...words("ID"), ...words("ID_LIKE")];
}
