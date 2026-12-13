import { readFileSync } from "node:fs";

/** The server as it names itself in its hello: its program name and the version in its package. */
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
