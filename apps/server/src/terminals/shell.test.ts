import { errorCode } from "@whaleshark/protocol";
import { describe, expect, test, vi } from "vite-plus/test";
import { userShell } from "../agent-environment.ts";
import { Programs } from "../program.ts";
import { preferredShell, terminalShell } from "./shell.ts";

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
