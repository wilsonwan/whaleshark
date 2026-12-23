import { execFile } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, test } from "vite-plus/test";
import { platformFor } from "../platform";
import { temporaryFolder } from "../ssh/test-support";
import { Requests } from "../update/requests";
import { LinuxHere } from "./local";
import { newSystem } from "./setup";
import { readSystems } from "./systems";
import { wslArguments } from "./transport";

const minute = 60_000;

/** Changes the Windows it runs on, so it runs only where the script says so. */
test.skipIf(!process.env.WHALESHARK_WSL_SETUP)(
  "sets up Linux on a real Windows without WSL",
  { timeout: 8 * minute },
  async () => {
    const platform = platformFor("win32");
    const { path: folder, remove } = await temporaryFolder();
    const steps: string[] = [];
    const lines: string[] = [];
    const linux = new LinuxHere({
      platform,
      env: process.env,
      folder,
      app: { name: "whaleshark-desktop", version: "1.0.0" },
      log: (line) => lines.push(line),
      install: {
        download: (url, signal, limit, receive) =>
          new Requests("1.0.0").file(url, signal, limit, receive),
        app: process.execPath,
      },
    });
    linux.onChange(({ setup }) => {
      if (setup && setup.step !== steps.at(-1)) steps.push(setup.step);
    });
    try {
      await linux.setup!.start();
      expect(linux.setup!.state, lines.join("\n")).toBeUndefined();
      expect(steps).toEqual(["check", "download", "permission", "linux", "check"]);
      const systems = await readSystems({ env: process.env, platform });
      expect(systems).toMatchObject([{ name: newSystem, first: true, unopened: false }]);
      const { stdout } = await promisify(execFile)(
        "wsl.exe",
        wslArguments(newSystem, 'id -u; sudo -n id -u; [ -w "$HOME" ] && echo own'),
        { env: { ...process.env, WSL_UTF8: "1" } },
      );
      expect(stdout).toBe("1000\n0\nown\n");
      expect(existsSync(join(folder, "linux-setup.msi"))).toBe(false);
      expect(
        readdirSync(process.env.ProgramFiles!).filter((name) => name.startsWith("Whaleshark")),
      ).toEqual([]);
    } finally {
      linux.close();
      await remove();
    }
  },
);
