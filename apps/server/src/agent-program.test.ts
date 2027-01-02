import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { locateProgram } from "./acp.ts";
import { antigravity } from "./antigravity.ts";
import { installedClaudeCode } from "./claude-code.ts";
import { installedCodex } from "./codex.ts";
import { copilot } from "./copilot.ts";
import { grok } from "./grok.ts";
import { installedOpenCode } from "./opencode.ts";
import { installedPi } from "./pi-program.ts";
import { Programs } from "./program.ts";
import { AgentLaunches } from "./agent-launch.ts";
import { findProgram, pathFolders } from "./agent-program.ts";

let root: string;
let first: string;
let second: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "ws-program-"));
  first = join(root, "first");
  second = join(root, "second", ".local", "bin");
  mkdirSync(first);
  mkdirSync(second, { recursive: true });
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function install(folder: string, name: string, mode = 0o755): string {
  const path = join(folder, name);
  writeFileSync(path, "#!/bin/sh\n");
  chmodSync(path, mode);
  return path;
}

describe("findProgram", () => {
  test("a folder named like the program does not hide a program in a later folder", () => {
    mkdirSync(join(first, "claude"));
    const path = install(second, "claude");
    expect(findProgram("claude", [first, second])).toBe(path);
  });

  test("a file without execute permission does not hide a program in a later folder", () => {
    install(first, "claude", 0o644);
    const path = install(second, "claude");
    expect(findProgram("claude", [first, second])).toBe(path);
  });

  test("with two candidates the first folder wins", () => {
    const path = install(first, "claude");
    install(second, "claude");
    expect(findProgram("claude", [first, second])).toBe(path);
    expect(findProgram("claude", [second, first])).toBe(join(second, "claude"));
  });

  test("a symbolic link is returned by its own path", () => {
    const target = install(second, "claude-2.1.345");
    const link = join(first, "claude");
    symlinkSync(target, link);
    expect(findProgram("claude", [first])).toBe(link);
  });

  test("a symbolic link to a file that does not exist does not count", () => {
    symlinkSync(join(root, "gone"), join(first, "claude"));
    expect(findProgram("claude", [first])).toBeUndefined();
  });

  test("a folder that does not exist is skipped", () => {
    const path = install(second, "claude");
    expect(findProgram("claude", [join(root, "missing"), second])).toBe(path);
  });
});

describe("pathFolders", () => {
  test("leaves out empty and relative entries", () => {
    expect(pathFolders("/usr/bin::bin:./tools:/opt/bin")).toEqual(["/usr/bin", "/opt/bin"]);
  });
});

function windows(...files: string[]) {
  const isFile = vi.fn((file: string) => files.includes(file));
  const system = new Programs(true, { isFile, checkExecute: vi.fn(), readLauncher: vi.fn() });
  return { system, isFile };
}

const roots = {
  UserProfile: "C:\\My Home",
  appData: "D:\\Roaming",
  LocalAppData: "E:\\Local",
  pathExt: ".cmd;.exe",
};

const installed = {
  claude: installedClaudeCode,
  codex: installedCodex,
  pi: installedPi,
  opencode: installedOpenCode,
  agy: locateProgram.bind(null, antigravity),
  copilot: locateProgram.bind(null, copilot),
  grok: locateProgram.bind(null, grok),
};

describe.each(Object.entries(installed))("%s on Windows", (name, locate) => {
  test.each([
    "C:\\My Home\\.local\\bin",
    "D:\\Roaming\\npm",
    "E:\\Local\\pnpm",
    "E:\\Local\\Microsoft\\WinGet\\Links",
    "C:\\My Home\\.bun\\bin",
    "C:\\My Home\\scoop\\shims",
  ])("finds a launcher under %s after PATH, respecting PATHEXT", (folder) => {
    const local = folder + "\\" + name;
    const first = "F:\\On Path\\" + name + ".exe";
    const { system } = windows(first, local + ".exe", local + ".cmd");
    expect(locate(roots, system)).toEqual({ command: local + ".cmd", args: [] });
    expect(locate({ ...roots, Path: '"F:\\On Path"' }, system)).toEqual({
      command: first,
      args: [],
    });
  });

  test("never searches relative, network or unexpanded folders, or guesses missing roots", () => {
    const { system, isFile } = windows();
    expect(locate({}, system)).toBeUndefined();
    expect(
      locate(
        {
          Path: ".;relative;;C:folder;\\rooted;\\\\host\\share;D:\\%missing%;//host/share",
          HOME: "relative",
          USERPROFILE: "\\\\host\\share",
          APPDATA: "C:relative",
          LOCALAPPDATA: "%missing%",
        },
        system,
      ),
    ).toBeUndefined();
    expect(isFile).not.toHaveBeenCalled();
  });
});

test.each([
  ["codex", "E:\\Local\\Programs\\OpenAI\\Codex\\bin\\codex.exe"],
  ["agy", "E:\\Local\\agy\\bin\\agy.exe"],
  ["copilot", "E:\\Local\\GitHubCopilotCLI\\copilot.exe"],
  ["grok", "C:\\My Home\\.grok\\bin\\grok.exe"],
] as const)("%s is found where its installer for Windows puts it", (name, file) => {
  const { system } = windows(file);
  expect(installed[name](roots, system)).toEqual({ command: file, args: [] });
  for (const other of Object.keys(installed) as (keyof typeof installed)[])
    if (other !== name) expect(installed[other](roots, system)).toBeUndefined();
});

test.each([
  ["pi", ".pi\\agent\\bin"],
  ["opencode", ".opencode\\bin"],
] as const)("%s has its own bin under an absolute HOME or the profile", (name, folder) => {
  const suffix = "\\" + folder + "\\" + name + ".exe";
  const home = "F:\\Preferred" + suffix;
  const profile = roots.UserProfile + suffix;
  const { system, isFile } = windows(home, profile);
  expect(installed[name]({ ...roots, hOmE: "F:\\Preferred" }, system)?.command).toBe(home);
  expect(installed[name]({ ...roots, HOME: "relative" }, system)?.command).toBe(profile);
  isFile.mockClear();
  expect(installedCodex(roots, system)).toBeUndefined();
  expect(isFile.mock.calls.some(([path]) => path.includes(folder))).toBe(false);
});

test("an ACP adapter can still supply its own folders after the common ones", () => {
  const command = "G:\\extra\\agy.exe";
  const { system } = windows(command);
  const program = { ...antigravity.program, folders: ["G:\\extra"] };
  expect(locateProgram({ ...antigravity, program }, roots, system)).toEqual({ command, args: [] });
});

test("POSIX discovery uses PATH, then the home bin and no Windows candidates", () => {
  const env = { ...roots, HOME: join(root, "second"), PATH: first };
  const local = install(second, "codex");
  const command = install(first, "codex");
  expect(installedCodex(env)).toEqual({ command, args: [] });
  expect(installedCodex({ ...env, PATH: "." })).toEqual({ command: local, args: [] });
});

test("a launch selection follows the computer's path rules without falling back", () => {
  const usual = "C:\\Tools\\codex.exe";
  const replacement = "C:\\Tools\\personal.cmd";
  const { system } = windows(usual, replacement);
  const env = { ...roots, Path: "C:\\Tools" };
  const launches = new AgentLaunches(root);
  const locate = launches.locate("codex", installedCodex);
  const args = ["", "  spaces  ", '"quoted"'];
  expect(() => launches.set("codex", { command: "/other", args }, system)).toThrow();
  for (const command of ["personal", replacement, "C:\\Tools\\personal"]) {
    launches.set("codex", { command, args }, system);
    expect(locate(env, system)).toEqual({ command: replacement, args });
  }
  launches.set("codex", { command: "gone", args }, system);
  expect(locate(env, system)).toBeUndefined();
  launches.set("codex", { command: null, args }, system);
  expect(locate(env, system)).toEqual({ command: usual, args });
  expect(launches.set("codex", { command: null, args: [...args] }, system)).toBe(false);
});
