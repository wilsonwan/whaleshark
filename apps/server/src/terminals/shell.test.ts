import { errorCode, maxPathLength } from "@whaleshark/protocol";
import { describe, expect, test, vi } from "vite-plus/test";
import { userShell } from "../agent-environment.ts";
import { isProgramFile, Programs } from "../program.ts";
import { discoverWindowsShells, windowsLaunch, preferredShell, terminalShell } from "./shell.ts";

function systemWith(windows: boolean, ...files: string[]) {
  const isFile = vi.fn((path: string) => files.includes(path));
  const system = new Programs(windows, {
    isFile,
    checkExecute(path) {
      if (!files.includes(path)) throw new Error("Not executable");
    },
    readLauncher: vi.fn(),
  });
  return { system, isFile };
}

describe("Windows terminals", () => {
  const bin = "C:\\Program Files\\PowerShell\\7";
  const env = {
    pAtH: ';;.;tools;D:\\Tools;"' + bin + '"',
    pAtHeXt: ".cmd;.EXE",
    sYsTeMrOoT: "C:\\Windows",
    SHELL: "D:\\Tools\\other.exe",
  };
  const modern = bin + "\\pwsh.exe";
  const classic = "D:\\Tools\\powershell.exe";
  const standard = "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe";

  test.each([
    { files: [classic, modern, standard], expected: modern },
    { files: [modern], expected: modern },
    { files: [classic], expected: classic },
    { files: [classic, standard], expected: classic },
    { files: [standard], expected: standard },
  ])("selects $expected for prompts and commands from $files", ({ files, expected }) => {
    const { system } = systemWith(true, env.SHELL, ...files);
    expect(terminalShell(system, env, env.SHELL)).toEqual({ executable: expected, args: [] });
    const line = "Write-Output '#!'";
    expect(terminalShell(system, env, env.SHELL, line)).toEqual({
      executable: expected,
      args: [
        "-NoLogo",
        "-NoProfile",
        "-EncodedCommand",
        Buffer.from(line, "utf16le").toString("base64"),
      ],
    });
  });

  test("uses the exact executable even if PATHEXT only lists batch files", () => {
    const { system } = systemWith(true, modern, modern + ".cmd");
    const source = { ...env, PATHEXT: ".cmd" };
    const shell = terminalShell(system, source, env.SHELL);
    expect(system.start(shell.executable, shell.args, source).command).toBe(modern);
  });

  test("ignores other interpreters, relative folders and a relative SystemRoot", () => {
    const { system, isFile } = systemWith(true, env.SHELL, "pwsh.exe", "tools\\powershell.exe");
    const source = { ...env, SystemRoot: "." };
    const interactive = vi.fn(() => env.SHELL);
    for (const line of [undefined, "echo hi"]) {
      isFile.mockClear();
      expect(preferredShell(system, interactive, line)).toBe("pwsh.exe");
      expect(() => terminalShell(system, source, env.SHELL, line)).toThrow(
        /PowerShell could not be found.*pwsh\.exe.*powershell\.exe/,
      );
      expect(isFile.mock.calls.flat()).toEqual([
        "D:\\Tools\\pwsh.exe",
        modern,
        classic,
        bin + "\\powershell.exe",
      ]);
    }
    expect(interactive).not.toHaveBeenCalled();
  });

  test.each([
    "D:\\Programs\\PowerShell\\7",
    "C:\\Local\\Microsoft\\WindowsApps",
    "C:\\Local\\Microsoft\\WinGet\\Links",
    "C:\\Local\\Programs\\PowerShell\\7",
    "C:\\Local\\PowerShell\\7",
    "C:\\Local\\Microsoft\\PowerShell",
    "C:\\Local\\Microsoft\\PowerShell\\7",
    "C:\\Local\\Microsoft\\WinGet\\Packages\\Microsoft.PowerShell_8wekyb3d8bbwe",
  ])("discovers PowerShell 7 in %s after PATH", (folder) => {
    const file = folder + "\\pwsh.exe";
    const source = { ...env, proGramFiles: "D:\\Programs", LocalAppData: "C:\\Local" };
    const list = vi.fn(() => [
      "Microsoft.PowerShell_8wekyb3d8bbwe",
      "Other",
      "Microsoft.PowerShell_..\\bad",
    ]);
    const { system } = systemWith(true, file, standard);
    expect(discoverWindowsShells(system, source, "auto", list)).toMatchObject({
      pwsh: file,
      effective: "pwsh",
    });
    if (folder.includes("Packages"))
      expect(list).toHaveBeenCalledWith("C:\\Local\\Microsoft\\WinGet\\Packages");
    else expect(list).not.toHaveBeenCalled();
    const both = systemWith(true, modern, file, classic);
    expect(discoverWindowsShells(both.system, source, "powershell", list)).toMatchObject({
      pwsh: modern,
      effective: "powershell",
    });
  });

  test.each([true, false])(
    "finds and starts a Store alias denied by stat (on PATH: %s)",
    (onPath) => {
      const folder = "C:\\Local\\Microsoft\\WindowsApps";
      const alias = folder + "\\pwsh.exe";
      const stat = (path: string) => {
        if (path === alias) throw Object.assign(new Error("Denied"), { code: "EACCES" });
        return { isFile: () => path === classic };
      };
      const lstat = vi.fn((path: string) => ({
        isFile: () => false,
        isSymbolicLink: () => path === alias,
      }));
      const system = new Programs(true, {
        isFile: (path) => isProgramFile(path, stat, lstat),
        checkExecute: vi.fn(),
        readLauncher: vi.fn(),
      });
      const source = {
        Path: (onPath ? folder + ";" : "") + "D:\\Tools",
        LocalAppData: "C:\\Local",
      };
      const shells = discoverWindowsShells(system, source, "auto", () => []);
      expect(shells).toMatchObject({ pwsh: alias, effective: "pwsh" });
      expect(system.start(alias, [], source).command).toBe(alias);
      expect(lstat.mock.calls).toEqual([[alias], [alias]]);
    },
  );

  test("checks the full executable path against the protocol limit in Unicode code points", () => {
    const drive = "C:\\";
    const suffix = "\\pwsh.exe";
    const folder = drive + "🐋".repeat(maxPathLength - drive.length - suffix.length);
    const tooLong = folder + "x";
    const { system, isFile } = systemWith(true, tooLong + suffix, folder + suffix);
    const shells = discoverWindowsShells(system, { Path: tooLong + ";" + folder }, "auto");
    expect(shells.pwsh).toBe(folder + suffix);
    expect(isFile).not.toHaveBeenCalledWith(tooLong + suffix);
  });

  test.each(["cmd", "bin", "MINGW64\\bin"])(
    "uses Git's Bash from %s, never a bare Bash on PATH",
    (folder) => {
      const git = "D:\\Git Tools";
      const path = git + "\\" + folder;
      const bash = git + "\\bin\\bash.exe";
      const other = git + "\\usr\\bin\\bash.exe";
      const wsl = "C:\\Windows\\System32\\bash.exe";
      const files = new Set([wsl, path + "\\git.exe", bash, other]);
      const isFile = vi.fn((file: string) => files.has(file));
      const system = new Programs(true, { isFile, checkExecute: vi.fn(), readLauncher: vi.fn() });
      const source = { Path: "C:\\Windows\\System32;\\\\host\\share\\cmd;bin;" + path };
      const scan = () => discoverWindowsShells(system, source, "git-bash");
      expect(scan()).toMatchObject({ "git-bash": bash, effective: "git-bash" });
      expect(discoverWindowsShells(system, source, "auto").effective).toBeNull();
      const line = "#!/usr/bin/env bash";
      expect(terminalShell(system, source, bash, line, "git-bash")).toEqual({
        executable: bash,
        args: ["-c", line],
      });
      files.delete(bash);
      expect(scan()["git-bash"]).toBe(other);
      files.delete(other);
      expect(() => windowsLaunch("git-bash", scan())).toThrow("Automatic cannot find a shell");
      files.add(path + "\\pwsh.exe");
      expect(windowsLaunch("git-bash", scan()).warning).toBe(
        "Git Bash is no longer installed. Using Automatic (PowerShell 7).",
      );
      files.add(bash);
      expect(windowsLaunch("git-bash", scan())).toMatchObject({
        shell: bash,
        windowsShell: "git-bash",
        warning: undefined,
      });
      expect(isFile).not.toHaveBeenCalledWith(wsl);
      expect(isFile.mock.calls.every(([file]) => /^[CD]:/.test(file))).toBe(true);
    },
  );

  test("refuses a leading #! before looking for a shell", () => {
    const { system, isFile } = systemWith(true, modern);
    expect(() => terminalShell(system, env, env.SHELL, "#!/bin/sh")).toThrow(
      expect.objectContaining({
        code: errorCode.unsupported,
        message: expect.stringContaining("#!"),
      }),
    );
    expect(isFile).not.toHaveBeenCalled();
  });
});

describe.each([
  { name: "Linux", env: { SHELL: "fish", PATH: "/tools:/bin" }, expected: "/tools/fish" },
  { name: "macOS", env: { SHELL: "", PATH: "/bin" }, expected: "/bin/zsh" },
  { name: "Linux under WSL", env: { SHELL: "/bin/bash", PATH: "/bin" }, expected: "/bin/bash" },
])("$name terminals", ({ env, expected }) => {
  test("uses the user's shell only for a prompt", () => {
    const { system } = systemWith(false, expected, "/bin/sh");
    const shell = userShell(env, () => "/bin/zsh");
    expect(terminalShell(system, env, shell)).toEqual({ executable: expected, args: [] });
    const line = "  printf '%s' \"$HOME\"  ";
    expect(preferredShell(system, () => shell, line)).toBe("/bin/sh");
    expect(terminalShell(system, env, shell, line)).toEqual({
      executable: "/bin/sh",
      args: ["-c", line],
    });
    expect(terminalShell(system, env, "missing", "#!/bin/sh")).toEqual({
      executable: "/bin/sh",
      args: ["-c", "#!/bin/sh"],
    });
  });
});
