import { describe, expect, test, vi } from "vite-plus/test";
import { ProgramRefusal, Programs } from "./program.ts";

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

  test.each(["python3.11", path + "\\python3.11"])("tries PATHEXT after the dot in %s", (name) => {
    const stem = path + "\\python3.11";
    const { system } = windows([stem, stem + ".exe", stem + ".cmd"]);
    expect(system.find(name, env, "agent")).toBe(stem + ".EXE");
    expect(system.find(name, { ...env, PATHEXT: ".CMD;.EXE" }, "agent")).toBe(stem + ".CMD");
  });

  test.each(["agent", "terminal"] as const)("unquotes absolute PATH entries for %s", (search) => {
    const { system } = windows([file]);
    const source = { PATH: '".";"relative";"' + path + '";"D:\\Tools"' };
    expect(system.folders(source, search)).toEqual([path, "D:\\Tools"]);
    expect(system.find("tool", source, search)).toBe(path + "\\tool.CMD");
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

const nodePathPrefix = [
  "@setlocal",
  "@if not defined NODE_PATH (",
  ' @set "NODE_PATH=C:\\lib"',
  ") else (",
  ' @set "NODE_PATH=C:\\lib;%NODE_PATH%"',
  ")",
].join("\n");

describe("direct Windows starts", () => {
  const args = ['"quoted"', "%NAME%", "two words", "", "a\nb"];

  test.each([".Exe", ".COM"])("starts %s with the original arguments", (ext) => {
    const command = path + "\\program" + ext;
    expect(windows([command]).system.start(command, args, env)).toEqual({
      command,
      args,
      options: { windowsHide: true, detached: false },
    });
  });

  test.each([
    [assigned.replaceAll(" ", "\t"), path + "\\pkg\\main.js"],
    [branches.replaceAll(" ", "\t").replaceAll("\n", "\r\n"), "C:\\pkg\\app.cjs"],
    [assigned, path + "\\pkg\\main.js"],
    [branches, "C:\\pkg\\app.cjs"],
    [branches.replace("@set PATHEXT", "@SETLOCAL\n  @SET PATHEXT"), "C:\\pkg\\app.cjs"],
    ['@node "%~dp0pkg\\main.js" %*', path + "\\pkg\\main.js"],
  ])("looks for Node on PATH for launcher %#", (source, target) => {
    const { system } = windows([file, node], source);
    expect(system.start(file, args, env)).toEqual({
      command: node,
      args: [target, ...args],
      options: { windowsHide: true, detached: false },
    });
  });

  test.each<[string, string[], string]>([
    [
      assigned.replace('"%_prog%"', '"%_prog%" --no-warnings'),
      ["--no-warnings"],
      path + "\\pkg\\main.js",
    ],
    [
      branches.replaceAll(' "%~dp0\\..', ' --no-warnings --stack-size=800 "%~dp0\\..'),
      ["--no-warnings", "--stack-size=800"],
      "C:\\pkg\\app.cjs",
    ],
    ['@node --trace-warnings "%~dp0pkg\\app.js" %*', ["--trace-warnings"], path + "\\pkg\\app.js"],
  ])("passes plain Node flags before the script for form %#", (source, flags, target) => {
    const { system } = windows([file, node], source);
    expect(system.start(file, args, env)).toEqual({
      command: node,
      args: [...flags, target, ...args],
      options: { windowsHide: true, detached: false },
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
      const source = nodePathPrefix + "\n" + branches;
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
        options: { windowsHide: true, detached: false },
      });
    },
  );

  test.each([
    [nodePathPrefix, "C:\\lib;D:\\prior"],
    ['@SET "NODE_PATH=C:\\lib"', "C:\\lib"],
  ])("applies NODE_PATH for a native launcher %#", (prefix, expected) => {
    const command = path + "\\pkg\\tool.exe";
    const { system } = windows([file, command], prefix + '\n@"%~dp0\\pkg\\tool.exe" %*');
    expect(system.start(file, args, { ...env, Node_Path: "D:\\prior" })).toEqual({
      command,
      args,
      options: { windowsHide: true, detached: false, env: { ...env, NODE_PATH: expected } },
    });
  });

  test("looks past node.cmd for a later node.exe", () => {
    const { system } = windows([file, path + "\\node.cmd", node], assigned);
    const child = system.start(file, args, env);
    expect(child.command.toLowerCase()).toBe(node.toLowerCase());
    expect(child.args).toEqual([path + "\\pkg\\main.js", ...args]);
  });

  test.each([{ files: [] }, { files: [path + "\\node.cmd"] }])(
    "starts the original launcher when Node is unavailable %#",
    ({ files }) => {
      const { system } = windows([file, ...files], nodePathPrefix + "\n" + branches);
      const child = system.start(file, ["hello"], env);
      expect(child.command).toBe("C:\\Windows\\System32\\cmd.exe");
      expect(child.args).toEqual(["/d", "/s", "/c", '""' + file + '" "hello""']);
      expect(child.options.env).toEqual({ ...env, NoDefaultCurrentDirectoryInExePath: "1" });
    },
  );

  test("requires a supported file type even if PATHEXT lists others", () => {
    const { system } = windows([path + "\\tool.OTHER"]);
    expect(() => system.start("tool", [], { ...env, PATHEXT: ".OTHER" })).toThrow(
      /type of Windows program/,
    );
  });
});

function runtimeWords(line: string) {
  const words: string[] = [];
  let i = 0;
  while (i < line.length) {
    if (line[i] === " " || line[i] === "\t") {
      i++;
      continue;
    }
    let quoted = false;
    let word = "";
    while (i < line.length) {
      if (!quoted && (line[i] === " " || line[i] === "\t")) break;
      const start = i;
      while (line[i] === "\\") i++;
      const count = i - start;
      if (line[i] === '"') {
        word += "\\".repeat(Math.floor(count / 2));
        if (count % 2) word += '"';
        else quoted = !quoted;
        i++;
      } else {
        word += line.slice(start, i);
        if (count === 0) word += line[i++];
      }
    }
    words.push(word);
  }
  return words;
}

describe("ordinary Windows batch files", () => {
  test.each([
    { args: ["--dir", "C:\\proj\\", "hello --yolo x"] },
    { args: ["C:\\my folder\\\\", "other\\folder", ""] },
    { args: ["", "\\", "\\\\", "\\\\\\", "", "two words", ""] },
    { args: ["a\\\\b\\ c", "\t", "&|<>^()", "C:\\last\\"] },
  ])("the C runtime reads the forwarded arguments unchanged for case %#", ({ args }) => {
    const { system } = windows([file]);
    const line = system.start(file, args, env).args[3];
    expect(runtimeWords(line.slice(1, -1))).toEqual([file, ...args]);
  });

  test.each([
    "echo custom\n" + assigned,
    "@\n" + assigned,
    '@node "%~dp0pkg\tmain.js" %*',
    '@set "NODE_PATH=C:\\lib\t"\n@"%~dp0tool.exe" %*',
    assigned + "\r",
    assigned.replace("%~dp0", "%~dp0 "),
    branches.replace(";.JS;=;%", ";.JS;=;%\t"),
    ...["\u00a0", "\uFEFF", "\v", "\f", "\r", "\u2028", "\u2029"].flatMap((space) => [
      space + assigned,
      assigned + space,
      branches.replace("if exist", "if" + space + "exist"),
      "@node --trace-warnings" + space + '"%~dp0main.js" %*',
      '@"%~dp0tool.exe"' + space + "%*",
    ]),
    branches.replace("app.cjs", "different.js"),
    branches.replace('node "', 'node --no-warnings "'),
    assigned.replace('"%_prog%"', '"%_prog%" --opt=%NAME%'),
    assigned.replace('"%_prog%"', '"%_prog%" --test & echo'),
    '@set "NODE_PATH=%other%"\n@"%~dp0\\pkg\\tool.exe" %*',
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
      args: ["/d", "/s", "/c", '""' + batch + '" "two words" "&|<>^()" "folder\\\\" """'],
      options: {
        windowsHide: true,
        detached: false,
        windowsVerbatimArguments: true,
        env: { cOmSpEc: "D:\\Sys\\CMD.EXE", NoDefaultCurrentDirectoryInExePath: "1" },
      },
    });
  });

  test("sets PATH-only lookup once for cmd and leaves the source environment alone", () => {
    const { system } = windows([file]);
    const source = { ...env, NODEFAULTCURRENTDIRECTORYINEXEPATH: "0" };
    expect(system.start(file, [], source).options.env).toEqual({
      ...env,
      NoDefaultCurrentDirectoryInExePath: "1",
    });
    expect(source.NODEFAULTCURRENTDIRECTORYINEXEPATH).toBe("0");
  });

  test.each(['a"b', "%NAME%", "100%", "!NAME!", "a\r", "a\nb", "a\0b"])(
    "refuses unsafe batch argument %#",
    (arg) => {
      const { system } = windows([file]);
      expect(() => system.start(file, [arg], env)).toThrow(ProgramRefusal);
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

  test("a missing command and an overlong batch argument have distinct failures", () => {
    const { system } = windows([file]);
    expect(() => system.start("missing", [], env)).toThrow(
      expect.objectContaining({ code: "ENOENT" }),
    );
    const line = system.start(file, [""], env);
    const fits = "a".repeat(8191 - [line.command, ...line.args].join(" ").length);
    expect(system.start(file, [fits], env).command).toBe(line.command);
    expect(() => system.start(file, [fits + "x"], env)).toThrow(ProgramRefusal);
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
