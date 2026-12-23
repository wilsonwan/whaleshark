import { backgroundSwitch } from "./background";
import type { Platform } from "./platform";
import { showWindow } from "./window";
import type { App } from "electron";
import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import { basename, join, resolve } from "node:path";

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

export function startInstance(
  app: InstanceApp,
  instance: Instance,
  getWindow: () => Parameters<typeof showWindow>[0] | undefined,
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
  if (!app.requestSingleInstanceLock()) exit(0);
  app.on("second-instance", (_event, args) => {
    const window = getWindow();
    if (window && !args.includes(`--${backgroundSwitch}`)) showWindow(window);
  });
  return sandboxOff;
}
