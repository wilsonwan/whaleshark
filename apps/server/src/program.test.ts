import { describe, expect, test, vi } from "vite-plus/test";
import { Programs } from "./program.ts";

const path = "C:\\My Tools";
const nodeFolder = "D:\\Runtime";
const node = nodeFolder + "\\node.EXE";
const file = path + "\\tool.cmd";
const env = { Path: path + ";" + nodeFolder, SystemRoot: "C:\\Windows" };

function windows(files: string[] = [], launcher?: string) {
  const regular = new Set(files.map((name) => name.toLowerCase()));
  const isFile = vi.fn((name: string) => regular.has(name.toLowerCase()));
  const checkExecute = vi.fn();
  const system = new Programs(true, { isFile, checkExecute, readLauncher: () => launcher });
  return { system, isFile, checkExecute };
}

describe("the program environment", () => {
  test.each(["PATH", "Path", "path"])("reads %s on Windows", (key) => {
    const { system } = windows([file]);
    const source = { [key]: path };
    expect(system.variable(source, "PATH")).toBe(path);
    expect(system.find("tool", source, "agent")).toBe(path + "\\tool.CMD");
  });

  test("the last spelling and value win, even when the first spelling returns", () => {
    const { system } = windows();
    const source = { Path: "first", PATH: "second", LANG: "de", lang: "en" };
    expect(system.variable(source, "path")).toBe("second");
    expect(system.environment(source, { Path: "third" })).toEqual({ Path: "third", lang: "en" });
    expect(source.Path).toBe("first");
  });
});

describe("Windows program lookup", () => {
  test.each([
    [undefined, ".COM"],
    ["", ".COM"],
    [".eXe;.cmd;.CoM", ".eXe"],
    [".cmd;.BAT;.EXE", ".cmd"],
    [".bat;.CMD", ".bat"],
    [".other;.EXE", ".other"],
  ])("uses Pathext %s in order", (Pathext, suffix) => {
    const stem = path + "\\tool";
    const { system, checkExecute } = windows(
      [".COM", ".exe", ".CMD", ".BAT", ".OTHER"].map((ext) => stem + ext),
    );
    expect(system.find("tool", { ...env, Pathext }, "agent")).toBe(stem + suffix);
    expect(checkExecute).not.toHaveBeenCalled();
  });

  test.each(["agent", "terminal"] as const)(
    "%s tries all extensions in one absolute folder before the next",
    (search) => {
      const { system, isFile } = windows([file, path + "\\tool", nodeFolder + "\\tool.exe"]);
      const PATH = ";.;bin;C:bin;\\rooted;;" + env.Path;
      expect(system.find("tool", { PATH }, search)).toBe(path + "\\tool.CMD");
      expect(isFile.mock.calls.map(([name]) => name)).toEqual(
        [".COM", ".EXE", ".BAT", ".CMD"].map((ext) => path + "\\tool" + ext),
      );
    },
  );

  test.each<[string, string | undefined]>([
    ["tool", undefined],
    ["tool.CmD", file],
    ["tool.bin", undefined],
    ["..\\tool", undefined],
    ["C:tool", undefined],
    ["\\tool", undefined],
    [path + "\\tool", file],
    [path + "\\tool.CmD", file],
    ["\\\\host\\share\\bin\\tool", "\\\\host\\share\\bin\\tool.cmd"],
  ])("resolves %s without searching the current folder", (name, expected) => {
    const { system } = windows([
      file,
      path + "\\tool.bin",
      path + "\\tool",
      "\\\\host\\share\\bin\\tool.cmd",
    ]);
    const PATH = name === "tool" ? ";;." : path;
    expect(system.find(name, { PATH }, "terminal")?.toLowerCase()).toBe(expected?.toLowerCase());
  });

  test("skips a non-file and never returns the extensionless script", () => {
    const { system } = windows([path + "\\tool"]);
    expect(system.find("tool", env, "agent")).toBeUndefined();
    expect(system.find(path + "\\tool", env, "agent")).toBeUndefined();
  });

  test("does not append extensions to an already matching name", () => {
    const { system, isFile } = windows([file + ".exe"]);
    expect(system.find(file, env, "agent")).toBeUndefined();
    expect(isFile.mock.calls).toEqual([[file]]);
  });

  test.each([".", ".."])("does not turn %s into a program next to a PATH folder", (name) => {
    const { system, isFile } = windows();
    expect(system.find(name, env, "agent")).toBeUndefined();
    expect(isFile).not.toHaveBeenCalled();
  });
});

const preamble = [
  "@echo off",
  "goto start",
  ":find_dp0",
  "set dp0=%~dp0",
  "exit /b",
  ":start",
  "setlocal",
  "call :find_dp0",
].join("\r\n");

const assigned = [
  preamble,
  'if exist "%dp0%\\node.exe" (',
  ' set "_prog=%dp0%\\node.exe"',
  ") else (",
  ' set "_prog=node"',
  " set PATHEXT=%PATHEXT:;.JS;=;%",
  ")",
  "",
  'endlocal & goto #_undefined_# 2>nul || title %comspec% & "%_prog%"  "%dp0%\\pkg\\main.js" %*',
].join("\r\n");

const branches = [
  '@if exist "%~dp0\\node.exe" (',
  '  "%~dp0\\node.exe" "%~dp0\\..\\pkg\\app.cjs" %*',
  ") else (",
  "  @set PATHEXT=%PATHEXT:;.JS;=;%",
  '  node "%~dp0\\..\\pkg\\app.cjs" %*',
  ")",
].join("\n");

describe("direct Windows starts", () => {
  const args = ['"quoted"', "%NAME%", "two words", "", "a\nb"];

  test.each([".Exe", ".COM"])("starts %s with the original arguments", (ext) => {
    const command = path + "\\program" + ext;
    expect(windows([command]).system.start(command, args, env)).toEqual({
      command,
      args,
      options: { windowsHide: true },
    });
  });

  test.each([
    [assigned, path + "\\pkg\\main.js"],
    [branches, "C:\\pkg\\app.cjs"],
    ['@node "%~dp0pkg\\main.js" %*', path + "\\pkg\\main.js"],
  ])("looks for Node on PATH for launcher %#", (source, target) => {
    const { system } = windows([file, node], source);
    expect(system.start(file, args, env)).toEqual({
      command: node,
      args: [target, ...args],
      options: { windowsHide: true },
    });
  });

  test.each([assigned, branches])("prefers the launcher's own Node for form %#", (source) => {
    const local = path + "\\node.exe";
    const { system } = windows([file, node, local], source);
    expect(system.start(file, args, { ...env, Path: nodeFolder }).command).toBe(local);
  });

  test.each([undefined, "D:\\more"])(
    "preserves a launcher's NODE_PATH prefix with prior value %s",
    (prior) => {
      const source = [
        "@setlocal",
        "@if not defined NODE_PATH (",
        ' @set "NODE_PATH=C:\\lib"',
        ") else (",
        ' @set "NODE_PATH=C:\\lib;%NODE_PATH%"',
        ")",
        branches,
      ].join("\n");
      const { system } = windows([file, node], source);
      const child = system.start(file, args, prior ? { ...env, Node_Path: prior } : env);
      expect(child.options.env).toEqual({
        ...env,
        NODE_PATH: prior ? "C:\\lib;D:\\more" : "C:\\lib",
      });
    },
  );

  test.each(['@"%~dp0\\pkg\\tool.exe" %*', preamble + '\r\n"%dp0%\\pkg\\tool.exe"   %*'])(
    "runs a native launcher target directly for form %#",
    (source) => {
      const command = path + "\\pkg\\tool.exe";
      const { system } = windows([file, command], source);
      expect(system.start(file, args, env)).toEqual({
        command,
        args,
        options: { windowsHide: true },
      });
    },
  );

  test("never leaves a missing Node to the child process search path", () => {
    expect(() => windows([file], assigned).system.start(file, [], env)).toThrow(/Node executable/);
  });

  test("requires a supported file type even if PATHEXT lists others", () => {
    const { system } = windows([path + "\\tool.OTHER"]);
    expect(() => system.start("tool", [], { ...env, PATHEXT: ".OTHER" })).toThrow(
      /type of Windows program/,
    );
  });
});

describe("ordinary Windows batch files", () => {
  test.each([
    "echo custom\n" + assigned,
    branches.replace("app.cjs", "different.js"),
    branches + "\necho done",
    '@node "%~dp0\\%NAME%.js" %*',
    '@node "%~dp0\\app.js" %1',
    undefined,
  ])("uses cmd for an unrecognised launcher %#", (source) => {
    const { system } = windows([file, node], source);
    expect(system.start(file, [], env).command).toBe("C:\\Windows\\System32\\cmd.exe");
  });

  test.each([".bat", ".CMD"])("quotes every word for %s with one outer pair for /s", (ext) => {
    const batch = path + "\\a&b" + ext;
    const { system } = windows([batch]);
    const args = ["two words", "&|<>^()", "folder\\", ""];
    expect(system.start(batch, args, { cOmSpEc: "D:\\Sys\\CMD.EXE" })).toEqual({
      command: "D:\\Sys\\CMD.EXE",
      args: ["/d", "/s", "/c", '""' + batch + '" "two words" "&|<>^()" "folder\\" """'],
      options: { windowsHide: true, windowsVerbatimArguments: true },
    });
  });

  test.each(['a"b', "%NAME%", "100%", "!NAME!", "a\r", "a\nb", "a\0b"])(
    "refuses unsafe batch argument %#",
    (arg) => {
      const { system } = windows([file]);
      expect(() => system.start(file, [arg], env)).toThrow(/Cannot pass .*batch file/);
    },
  );

  test("applies the same rules to the batch file name", () => {
    const batch = path + "\\%name%.cmd";
    expect(() => windows([batch]).system.start(batch, [], env)).toThrow(/Cannot pass/);
  });

  test("refuses a command that would exceed the batch command line limit", () => {
    const { system } = windows([file]);
    expect(() => system.start(file, ["a".repeat(4096), "b".repeat(4096)], env)).toThrow(/too long/);
  });

  test("quotes the interpreter's own argument when its path has spaces", () => {
    const { system } = windows([file]);
    const start = system.start("tool", [], { ...env, systemroot: "D:\\My Windows" });
    expect(start.command).toBe("D:\\My Windows\\System32\\cmd.exe");
    expect(start.options.argv0).toBe('"' + start.command + '"');
  });

  test.each(["cmd.exe", "C:cmd.exe", "\\cmd.exe", "D:\\other.exe"])(
    "refuses interpreter %s",
    (ComSpec) => {
      const { system } = windows([file]);
      expect(() => system.start(file, [], { ComSpec, SystemRoot: "." })).toThrow(/absolute path/);
    },
  );
});

test("Unix keeps distinct variable names and passes commands and arguments through", () => {
  const system = new Programs(false, {
    isFile: () => false,
    checkExecute: vi.fn(),
    readLauncher: vi.fn(),
  });
  const source = { PATH: "/bin", Path: "elsewhere" };
  expect(system.environment(source)).toEqual(source);
  expect(system.variable(source, "path")).toBeUndefined();
  expect(system.start("a.cmd", ["%x%"], source)).toEqual({
    command: "a.cmd",
    args: ["%x%"],
    options: {},
  });
});

test("Unix terminals accept relative folders and executable directories while agents require files", () => {
  const checkExecute = vi.fn();
  const system = new Programs(false, { isFile: () => false, checkExecute, readLauncher: vi.fn() });
  const source = { PATH: ":bin::/usr/bin" };
  expect(system.find("tool", source, "agent")).toBeUndefined();
  expect(system.find("tool", source, "terminal")).toBe("bin/tool");
  expect(checkExecute.mock.calls).toEqual([["bin/tool"]]);
});
