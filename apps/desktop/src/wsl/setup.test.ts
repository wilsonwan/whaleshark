import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Readable } from "node:stream";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { platformFor } from "../platform";
import type { Spawn } from "../ssh/run-limited";
import { temporaryFolder } from "../ssh/test-support";
import { LinuxHere } from "./local";
import { linuxUser, newSystem, type LinuxSetupState } from "./setup";
import { ids, registry, standInWindows } from "./test-support";
import { askScript } from "./powershell";
import { elevatedScript, wslInstaller } from "./windows-part";

vi.mock("./windows-part", async (original) => {
  const real = await original<typeof import("./windows-part")>();
  const content = Buffer.from("the installer");
  Object.assign(real.wslInstaller, {
    size: content.length,
    sha256: createHash("sha256").update(content).digest("hex"),
  });
  return real;
});

interface Answer {
  exitCode?: number;
  output?: string;
}

const unopened =
  '"Version"=dword:00000002\r\n"RunOOBE"=dword:00000001\r\n"DefaultUid"=dword:00000000\r\n';
const made = (values?: string) =>
  registry(ids.ubuntu, [{ id: ids.ubuntu, name: newSystem, values }]);
const welcomeSeen =
  "reg.exe add HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Lxss /v OOBEComplete /t REG_DWORD /d 1 /f";
const missing = { exitCode: 50 };
const failure = (code: string) => ({ exitCode: 1, output: `Fehler. Fehlercode: ${code}\r\n` });

let root: string;
let remove: () => Promise<void>;
let open: LinuxHere[] = [];
beforeEach(async () => {
  ({ path: root, remove } = await temporaryFolder());
});
afterEach(async () => {
  for (const linux of open) linux.close();
  open = [];
  await remove();
});

function fixture(options: { startedAt?: number } = {}) {
  const windows = standInWindows(root);
  const answers = {
    facts: { output: "False True\r\n" } as Answer,
    status: [{ exitCode: 0 }] as Answer[],
    install: [{ exitCode: 0 }] as Answer[],
    elevated: [{ exitCode: 0 }] as Answer[],
    manage: { exitCode: 0 } as Answer,
    shutdown: { exitCode: 0 } as Answer,
  };
  const calls: string[] = [];
  const next = (list: Answer[]) => (list.length > 1 ? list.shift()! : list[0]!);
  windows.command("awk", "exit 0");
  for (const name of ["useradd", "usermod", "visudo"])
    windows.command(name, `echo "${name} $*" >> '${root}/root.log'`);
  windows.command("install", `cat "$3" >> '${root}/root.log'`);
  const spawn = ((program: string, args: string[], rest: Parameters<Spawn>[2]) => {
    const name = program.split("\\").at(-1)!;
    const reply = ({ exitCode = 0, output = "" }: Answer) => {
      const child = Object.assign(new EventEmitter(), {
        stdout: Readable.from(output ? [Buffer.from(output)] : []),
      });
      child.stdout.once("end", () => child.emit("close", exitCode));
      return child;
    };
    if (name === "powershell.exe") {
      const script = Buffer.from(args.at(-1)!, "base64").toString("utf16le");
      const facts = script.includes("HypervisorPresent");
      calls.push(facts ? "facts" : "permission");
      return reply(facts ? answers.facts : next(answers.elevated));
    }
    if (name === "shutdown.exe" || (name === "reg.exe" && args[0] === "add")) {
      calls.push([name, ...args].join(" "));
      return reply(name === "reg.exe" ? {} : answers.shutdown);
    }
    if (name === "wsl.exe" && args[0] === "--status") return reply(next(answers.status));
    if (name === "wsl.exe" && args[0] === "--install") {
      calls.push(args.join(" "));
      const answer = next(answers.install);
      if (!answer.exitCode) windows.state.registry ??= made(unopened);
      return reply(answer);
    }
    if (name === "wsl.exe" && args[0] === "--manage") {
      calls.push(args.join(" "));
      if (!answers.manage.exitCode) windows.state.registry = made();
      return reply(answers.manage);
    }
    return windows.spawn(program, args, rest);
  }) as unknown as Spawn;
  const steps: string[] = [];
  const download = vi.fn(
    async (
      _url: string,
      _signal: AbortSignal,
      _limit: number,
      receive: (...args: [Buffer, number]) => Promise<void>,
    ) => {
      const bytes = Buffer.from("the installer");
      await receive(bytes, bytes.length);
    },
  );
  const linux = new LinuxHere({
    platform: platformFor("win32"),
    env: { SystemRoot: "C:\\Windows" },
    folder: root,
    app: { name: "test", version: "1.0.0" },
    log: () => {},
    spawn,
    install: {
      download,
      app: "C:\\Program Files\\Whaleshark\\Whaleshark.exe",
      user: "José Müller",
      startedAt: () => options.startedAt ?? 1_000_000,
    },
  });
  open.push(linux);
  linux.onChange(({ setup }) => {
    if (setup && setup.step !== steps.at(-1)) steps.push(setup.step);
  });
  const setup = linux.setup!;
  const retry = vi.spyOn(linux.connection, "retry");
  const failed = () => (setup.state as LinuxSetupState & { message: string }).message;
  return { windows, answers, calls, steps, download, linux, setup, retry, failed };
}

const pending = () => existsSync(join(root, "linux-setup.json"));
const secondStart = () => {
  for (const linux of open) linux.close();
  open = [];
  for (const name of ["bin", "systemd"]) rmSync(join(root, name), { recursive: true });
};

test("sets up everything on a computer without WSL, and makes the Linux user itself", async () => {
  const { answers, setup, steps, calls, retry, download } = fixture();
  answers.status = [missing];
  await setup.start();
  expect(steps).toEqual(["check", "download", "permission", "linux", "check"]);
  expect(setup.state).toBeUndefined();
  expect(download.mock.calls[0]![0]).toBe(wslInstaller.url);
  expect(calls).toEqual([
    "facts",
    "permission",
    welcomeSeen,
    `--install ${newSystem} --no-launch`,
    `--manage ${newSystem} --set-default-user josemuller`,
  ]);
  const log = readFileSync(join(root, "root.log"), "utf8");
  expect(log).toContain("useradd --create-home --shell /bin/bash --uid 1000 josemuller\n");
  expect(log).toContain("josemuller ALL=(ALL) NOPASSWD:ALL\n");
  expect(retry).toHaveBeenCalledExactlyOnceWith("person");
  expect(pending()).toBe(false);
  expect(existsSync(join(root, "linux-setup.msi"))).toBe(false);
});

test("waits for a restart, asks again until there was one, and then goes on by itself", async () => {
  const first = fixture();
  first.answers.status = [missing];
  first.answers.elevated = [{ exitCode: 3010 }];
  await first.setup.start();
  expect(first.setup.state).toEqual({ step: "restart" });
  expect(first.calls.at(-1)).toBe(
    'reg.exe add HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\RunOnce /v Whaleshark /t REG_SZ /d "C:\\Program Files\\Whaleshark\\Whaleshark.exe" /f',
  );
  await first.setup.start();
  expect(first.setup.state).toEqual({ step: "restart" });
  expect(await first.setup.restartWindows()).toBe(true);
  expect(first.calls.at(-1)).toBe("shutdown.exe /r /t 0");

  secondStart();
  const same = fixture({ startedAt: 1_000_900 });
  await same.setup.resume();
  expect(same.setup.state).toEqual({ step: "restart" });
  expect(same.calls).toEqual([]);

  secondStart();
  const later = fixture({ startedAt: 9_000_000 });
  await later.setup.resume();
  expect(later.steps).toEqual(["check", "linux", "check"]);
  expect(later.setup.state).toBeUndefined();
  expect(pending()).toBe(false);
});

test("goes on at the next start when the app closed in between, and does nothing unasked", async () => {
  const idle = fixture();
  await idle.setup.resume();
  expect(idle.calls).toEqual([]);
  expect(await idle.setup.restartWindows()).toBe(false);
  secondStart();
  writeFileSync(join(root, "linux-setup.json"), "{}\n");
  writeFileSync(join(root, "linux-setup.msi"), "half of it");
  const again = fixture();
  await again.setup.resume();
  expect(again.steps).toEqual(["check", "linux", "check"]);
  expect(existsSync(join(root, "linux-setup.msi"))).toBe(false);
});

test("says that virtualisation is off before anything is downloaded", async () => {
  const { answers, setup, failed, download, calls } = fixture();
  answers.status = [missing];
  answers.facts = { output: "False False\r\n" };
  await setup.start();
  expect(failed()).toContain("virtualisation is turned off");
  expect(failed()).not.toContain("Windows reported");
  expect(download).not.toHaveBeenCalled();
  expect(calls).toEqual(["facts"]);
  expect(pending()).toBe(false);
});

test("says that the people who manage the computer forbid it", async () => {
  const { answers, setup, failed, calls } = fixture();
  answers.status = [{ exitCode: -1, output: "Nein. Wsl/ERROR_ACCESS_DISABLED_BY_POLICY" }];
  await setup.start();
  expect(failed()).toContain("do not allow Linux");
  expect(calls).toEqual(["facts"]);
});

test.each([
  [1223, "did not get permission"],
  [10, "was damaged"],
  [11, "could not install WSL"],
  [12, "could not install WSL"],
  [1, "could not install WSL"],
])(
  "the Windows part ending with %i says why and leaves nothing behind",
  async (exitCode, words) => {
    const { answers, setup, failed, retry } = fixture();
    answers.status = [missing];
    answers.elevated = [{ exitCode }, { exitCode: 0 }];
    await setup.start();
    expect(failed()).toContain(words);
    expect(pending()).toBe(false);
    expect(existsSync(join(root, "linux-setup.msi"))).toBe(false);
    await setup.start();
    expect(setup.state).toBeUndefined();
    expect(retry).toHaveBeenCalledOnce();
  },
);

test("an installer that is not Microsoft's is never started", async () => {
  const { answers, setup, failed, download, calls } = fixture();
  answers.status = [missing];
  download.mockImplementationOnce(async (_url, _signal, _limit, receive) => {
    await receive(Buffer.from("the uninstaller"), 15);
  });
  await setup.start();
  expect(failed()).toContain("damaged");
  download.mockRejectedValueOnce(new Error("offline"));
  await setup.start();
  expect(failed()).toContain("internet connection");
  expect(calls).toEqual(["facts", "facts"]);
});

test("turns on the missing part of Windows where WSL itself is there", async () => {
  const { answers, setup, calls, download } = fixture();
  const off = failure(
    "Wsl/InstallDistro/Service/RegisterDistro/WSL_E_VIRTUAL_MACHINE_PLATFORM_REQUIRED",
  );
  answers.install = [off, { exitCode: 0 }];
  await setup.start();
  expect(calls.filter((call) => call === "permission")).toHaveLength(1);
  expect(download).not.toHaveBeenCalled();
  expect(setup.state).toBeUndefined();
  answers.install = [off];
  await setup.start();
  expect(setup.state).toMatchObject({
    step: "failed",
    message: expect.stringContaining("virtualisation"),
  });
});

test("finishes an Ubuntu that nobody opened, and keeps one that has a user", async () => {
  const { windows, answers, setup, calls, linux, failed } = fixture();
  windows.state.registry = made(unopened);
  answers.install = [failure("Wsl/InstallDistro/ERROR_ALREADY_EXISTS")];
  answers.manage = { exitCode: 1 };
  await setup.start();
  expect(failed()).toContain("Microsoft Store");
  expect(await linux.logs()).toBeUndefined();
  expect(linux.state.systems).toEqual([]);
  answers.manage = { exitCode: 0 };
  await setup.start();
  expect(setup.state).toBeUndefined();
  calls.length = 0;
  await setup.start();
  expect(calls).toEqual(["facts", welcomeSeen, `--install ${newSystem} --no-launch`]);
});

test("a failed installation of Linux names the code of Windows and not its text", async () => {
  const { answers, setup, failed } = fixture();
  answers.install = [failure("Wsl/InstallDistro/WININET_E_NAME_NOT_RESOLVED")];
  await setup.start();
  expect(failed()).toMatch(/internet connection.*WININET_E_NAME_NOT_RESOLVED\.$/);
  expect(failed()).not.toContain("Fehler");
});

test("a Windows name becomes a Linux name", () => {
  expect(linuxUser("José Müller")).toBe("josemuller");
  expect(linuxUser("王伟")).toBe("user");
  expect(linuxUser("42-$(reboot)")).toBe("reboot");
  expect(linuxUser("a".repeat(60))).toHaveLength(28);
});

test("the path of the installer reaches the administrator's script as data", () => {
  const path = "C:\\Users\\O'Neil $(calc)\\x.msi";
  const script = elevatedScript(path);
  expect(script).not.toContain("O'Neil");
  expect(script).toContain(Buffer.from(path).toString("base64"));
  expect(askScript(script).length * 3).toBeLessThan(32_000);
});

test("never says again that Linux is missing once it is there", async () => {
  const { linux, setup } = fixture();
  const seen: string[] = [];
  const note = () => {
    const { state } = linux.connection;
    if (state.state === "not-installed") seen.push(linux.state.setup ? "setting up" : state.reason);
  };
  linux.connection.onStateChange(note);
  linux.onChange(note);
  linux.connection.start();
  await vi.waitFor(() => expect(seen).toContain("no-linux"), 5_000);
  seen.length = 0;
  await setup.start();
  expect(seen).toContain("setting up");
  expect(seen).not.toContain("no-linux");
  expect(setup.state).toBeUndefined();
  expect(linux.connection.state).not.toMatchObject({ reason: "no-linux" });
});
