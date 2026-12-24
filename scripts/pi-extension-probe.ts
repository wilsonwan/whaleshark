import { createHash } from "node:crypto";
import { fstatSync } from "node:fs";
import { spawnSync } from "node:child_process";
import type register from "../apps/server/src/pi-extension.ts";

if (process.argv[2] === "--child") {
  try {
    process.exit(fstatSync(3).isSocket() ? 1 : 0);
  } catch (caught) {
    if ((caught as NodeJS.ErrnoException).code !== "EBADF") throw caught;
    process.exit(0);
  }
}
const extension = (await import(process.argv[2]!)) as { default: typeof register };
const received: unknown[] = [];
const api = {
  getActiveTools: () => [],
  on() {},
  registerMcpServer(name: string, config: unknown) {
    if (process.argv.includes("--refuse")) throw new Error("Refused");
    received.push([name, config]);
  },
};
extension.default(api);
extension.default(api);
try {
  fstatSync(3);
  process.exitCode = 1;
} catch (caught) {
  if ((caught as NodeJS.ErrnoException).code !== "EBADF") throw caught;
  const child = spawnSync(
    process.execPath,
    ["--disable-sigusr1", import.meta.filename, "--child"],
    {
      stdio: ["ignore", "ignore", "ignore", 3],
      timeout: 5000,
    },
  );
  if (child.status !== 0 && (child.error as NodeJS.ErrnoException | undefined)?.code !== "EBADF")
    process.exitCode = 1;
}
console.log(createHash("sha256").update(JSON.stringify(received)).digest("hex"));
