import { readFileSync } from "node:fs";

export const serverApp: { name: string; version: string } = {
  name: "whaleshark-server",
  version: readVersion(),
};

function readVersion(): string {
  const manifest = JSON.parse(
    readFileSync(new URL("../package.json", import.meta.url), "utf8"),
  ) as { version?: unknown };
  if (typeof manifest.version !== "string" || manifest.version === "") {
    throw new Error("apps/server/package.json has no version");
  }
  return manifest.version;
}
