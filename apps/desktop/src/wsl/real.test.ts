import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type { ServerRelease } from "@whaleshark/server-release";
import { afterAll, beforeAll, describe, expect, test, vi } from "vite-plus/test";
import { platformFor } from "../platform";
import { killRunningSsh } from "../ssh/carrier";
import { MachineRegistry } from "../ssh/machines";
import { MachineStore } from "../ssh/store";
import { temporaryFolder } from "../ssh/test-support";
import { Setup } from "../setup/actions";
import { ChoiceStore } from "./choice";
import { LinuxHere } from "./local";
import { linuxUser } from "./setup";
import { readSystems } from "./systems";
import { wslArguments } from "./transport";

const { WHALESHARK_WSL_SYSTEM: name = "", WHALESHARK_WSL_SERVERS: servers = "" } = process.env;
const minute = 60_000;
const user = linuxUser(userInfo().username);
const home = `/home/${user}`;

function releases(): ServerRelease[] {
  return readdirSync(servers)
    .toSorted()
    .map((file) => {
      const bytes = readFileSync(join(servers, file));
      const version = /^whaleshark-server-(.+)-linux-x64\.tar\.gz$/.exec(file)![1]!;
      const record = {
        name: file,
        size: bytes.length,
        sha256: createHash("sha256").update(bytes).digest("hex"),
      };
      return {
        version,
        files: {
          "linux-x64": record,
          "linux-arm64": { ...record, name: file.replace("x64", "arm64") },
        },
      };
    });
}

const run = async (args: string[]) =>
  (
    await promisify(execFile)("wsl.exe", args, { env: { ...process.env, WSL_UTF8: "1" } })
  ).stdout.replaceAll("\0", "");
const running = async () => (await run(["--list", "--running", "--quiet"])).includes(name);
/**
 * Asked of Windows, because a command in Linux would itself keep Linux running. The `wsl.exe` of
 * Windows starts a second one with the same words, which is not another holder.
 */
const holders = async () => {
  const query = `$all = @(Get-CimInstance Win32_Process -Filter "Name='wsl.exe'" | Where-Object { $_.CommandLine -like '* hold*' }); @($all | Where-Object { $all.ProcessId -notcontains $_.ParentProcessId }).Count`;
  const { stdout } = await promisify(execFile)("powershell.exe", [
    "-NoProfile",
    "-NonInteractive",
    "-Command",
    query,
  ]);
  return Number(stdout);
};
const inLinux = (script: string) => run(wslArguments(name, script));

describe.skipIf(!name)(
  "the server in a real Linux system of Windows",
  { timeout: 5 * minute },
  () => {
    const platform = platformFor("win32");
    let app: Awaited<ReturnType<typeof start>>;
    let folder: string;
    let remove: () => Promise<void>;

    async function start(release: ServerRelease) {
      const linux = new LinuxHere({
        platform,
        env: process.env,
        folder,
        app: { name: "whaleshark-desktop", version: release.version },
        log: console.log,
      });
      const machines = new MachineRegistry({
        local: linux.connection,
        store: new MachineStore(folder, Date.now, platform),
        gate: { refresh: async () => ({ ok: true }) },
        connect: () => linux.connection,
        describe: async () => ({ error: "unused" }),
      });
      const setup = new Setup({
        home: homedir(),
        env: process.env,
        registry: machines,
        commands: { get: () => linux.commands },
        release,
        linux,
      });
      const seen = new Set<string>();
      linux.connection.onStateChange((state) => {
        const { state: name, starting } = state as { state: string; starting?: boolean };
        seen.add(starting ? "starting" : name);
      });
      machines.start();
      const until = (expected: object) =>
        vi.waitFor(() => expect(linux.connection.state).toMatchObject(expected), {
          timeout: minute,
          interval: 100,
        });
      return {
        linux,
        setup,
        until,
        seen,
        close: () => {
          machines.close();
          linux.close();
        },
      };
    }

    beforeAll(async () => {
      ({ path: folder, remove } = await temporaryFolder());
      const systems = await readSystems({ env: process.env, platform });
      const system = systems?.find((item) => item.name === name);
      expect(system).toMatchObject({ unopened: false });
      new ChoiceStore(folder).write({ system: system!.id, served: false });
      app = await start(releases()[0]!);
    });
    afterAll(async () => {
      app?.close();
      killRunningSsh();
      await remove?.();
    });

    test("turns systemd on and restarts Linux", async () => {
      await app.until({ state: "not-installed", reason: "no-systemd" });
      expect(await app.setup.invoke("enableSystemd", "local")).toEqual({ ok: true });
      await app.until({ state: "not-installed", reason: "missing" });
    });

    test("installs what is missing and then the server, and talks to it", async () => {
      const [first] = releases();
      const probe = await app.setup.invoke("probe", "local");
      expect(probe.report).toMatchObject({ current: null, adds: ["curl", "ca-certificates"] });
      app.seen.clear();
      expect(await app.setup.invoke("install", "local")).toMatchObject({ ok: true });
      await app.until({ state: "connected", server: { version: first!.version } });
      expect([...app.seen]).not.toContain("not-running");
      expect(await inLinux(`loginctl show-user ${user} --property=Linger --value`)).toBe("yes\n");
      expect(await app.linux.connection.request("folders.list", {}, undefined)).toMatchObject({
        outcome: "result",
        result: { home },
      });
    });

    test("finds folders of Windows and the logs of Linux", async () => {
      const made = join(folder, "Größe & 100% 日本 $HOME");
      mkdirSync(made);
      const reply = await app.linux.folder(made);
      expect(reply).toHaveProperty("path");
      const { path } = reply as { path: string };
      expect(path).toMatch(/^\/mnt\/[a-z]\/.*Größe & 100% 日本 \$HOME$/);
      expect(await app.linux.connection.request("folders.list", { path }, undefined)).toMatchObject(
        {
          outcome: "result",
          result: { path },
        },
      );
      expect(await app.linux.logs()).toContain(`\\${name}\\home\\${user}\\.whaleshark\\logs`);
      const own = await app.linux.folder(`\\\\wsl.localhost\\${name}\\home\\${user}`);
      expect(own).toEqual({ path: home });
    });

    test("updates to the server of a newer app, and goes back", async () => {
      const [first, second] = releases();
      app.close();
      app = await start(second!);
      await app.until({ state: "connected", server: { version: first!.version } });
      await vi.waitFor(() => expect(app.linux.connection.directory.activity).toBe("idle"), minute);
      expect(await app.setup.invoke("update", "local", "now")).toMatchObject({ ok: true });
      await app.until({ state: "connected", server: { version: second!.version } });
      await vi.waitFor(() => expect(app.linux.connection.directory.activity).toBe("idle"), minute);
      expect(await app.setup.invoke("rollbackPreview", "local")).toMatchObject({
        preview: { from: second!.version, to: first!.version },
      });
      expect(await app.setup.invoke("rollback", "local")).toMatchObject({ ok: true });
      await app.until({ state: "connected", server: { version: first!.version } });
    });

    test("starts the server again after Linux stopped", async () => {
      app.seen.clear();
      await run(["--terminate", name]);
      await vi.waitFor(
        () => expect(app.linux.connection.state).not.toMatchObject({ state: "connected" }),
        minute,
      );
      await app.until({ state: "connected" });
      expect([...app.seen]).toEqual(["starting", "connected"]);
    });

    test("one holder keeps Linux running after the app closed, and Linux stops after it", async () => {
      const slow = { timeout: 2 * minute, interval: 2000 };
      await vi.waitFor(async () => expect(await holders()).toBe(1), slow);
      app.close();
      await vi.waitFor(async () => expect(await holders()).toBe(0), slow);
      expect(await running()).toBe(true);
      await vi.waitFor(async () => expect(await running()).toBe(false), slow);
    });

    test("starts Linux and the server when the app opens, and uninstalls", async () => {
      app = await start(releases()[0]!);
      await app.until({ state: "connected" });
      expect([...app.seen]).toEqual(["starting", "connected"]);
      await inLinux(
        '"$HOME/.local/share/whaleshark/server/current/node" "$HOME/.local/share/whaleshark/server/current/lib/main.js" uninstall',
      );
      await vi.waitFor(
        () => expect(app.linux.connection.state).not.toMatchObject({ state: "connected" }),
        minute,
      );
    });
  },
);
