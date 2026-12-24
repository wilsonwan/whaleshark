import type { Platform } from "./platform";
import type { App } from "electron";
import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import { basename, join, resolve } from "node:path";

/** Given to a new start of the app that takes the place of the running one. `AppRun` knows this name. */
export const takeOverSwitch = "takes-over";

export type Instance = { kind: "default" } | { kind: "other"; id: string; label: string };

function canonical(path: string) {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}

export function instanceFor(dataDir: string, home: string): Instance {
  const path = canonical(dataDir);
  if (path === canonical(join(home, ".whaleshark"))) return { kind: "default" };
  return {
    kind: "other",
    id: createHash("sha256").update(path).digest("hex").slice(0, 12),
    label:
      basename(resolve(dataDir))
        .replace(/[^A-Za-z0-9._-]/g, "-")
        .slice(0, 40) || "-",
  };
}

export const sandboxMessage =
  "Whaleshark does not run without its sandbox. Allow user namespaces for Whaleshark as documented by your distribution. On Ubuntu, use an AppArmor profile that permits user namespaces for the app.";

type InstanceApp = Pick<
  App,
  "setPath" | "getPath" | "setDesktopName" | "setAppUserModelId" | "requestSingleInstanceLock"
> & {
  on(
    event: "second-instance",
    listener: (event: unknown, args: readonly string[]) => void,
  ): unknown;
  commandLine: Pick<App["commandLine"], "appendSwitch" | "hasSwitch" | "getSwitchValue">;
};

const lockMs = 100;
const lockTries = 600;

/** Asks for the lock until the app that runs now has ended. Each time, that app is told about this start. */
function takeOver(app: InstanceApp) {
  const still = new Int32Array(new SharedArrayBuffer(4));
  for (let tries = 0; tries < lockTries; tries++) {
    if (app.requestSingleInstanceLock()) return true;
    Atomics.wait(still, 0, 0, lockMs);
  }
  return false;
}

export function startInstance(
  app: InstanceApp,
  instance: Instance,
  startedAgain: (args: readonly string[]) => void,
  exit: (code: number) => never,
  platform: Platform,
  packaged = false,
) {
  const command = app.commandLine;
  const sandboxOff = command.hasSwitch("no-sandbox");
  if (
    sandboxOff &&
    packaged &&
    platform.name === "linux" &&
    command.hasSwitch("whaleshark-userns-blocked")
  ) {
    console.error("Chromium’s sandbox is off because this system blocks user namespaces.");
  } else if (sandboxOff) {
    console.error(
      platform.localServer ? sandboxMessage : "Whaleshark does not run without its sandbox.",
    );
    exit(1);
  }
  const storage =
    instance.kind === "default" ? "whaleshark" : join("whaleshark-instances", instance.id);
  const override = command.hasSwitch("smoke") && command.getSwitchValue("smoke-user-data");
  app.setPath("userData", override || join(app.getPath("appData"), storage));
  const name = instance.kind === "default" ? "whaleshark" : `whaleshark-${instance.id}`;
  if (platform.appUserModelId) app.setAppUserModelId(platform.appUserModelId);
  else {
    app.setDesktopName(name);
    command.appendSwitch("class", name);
  }
  if (!(command.hasSwitch(takeOverSwitch) ? takeOver(app) : app.requestSingleInstanceLock()))
    exit(0);
  app.on("second-instance", (_event, args) => startedAgain(args));
  return sandboxOff;
}
