import { macGroupPrograms } from "./agent-programs.ts";
import type { TreePlatform } from "./program-tree.ts";
import { accessSync, constants, lstatSync, readFileSync, statSync, type Stats } from "node:fs";
import { localFolder } from "./host-paths.ts";
import { posix, win32 } from "node:path";

type Environment = Readonly<Record<string, string | undefined>>;
type Search = "agent" | "terminal";

/** The longest command line cmd.exe accepts, in characters. */
const maxBatchLength = 8191;

const refusals = {
  type: "Cannot start this type of Windows program.",
  interpreter:
    "Cannot start a batch file without an absolute path to cmd.exe from SystemRoot or ComSpec.",
  length: "The command line is too long for a Windows batch file.",
  character: "Cannot pass a line break, NUL, double quote, % or ! to a Windows batch file.",
};

export class ProgramRefusal extends Error {
  constructor(reason: keyof typeof refusals) {
    super(refusals[reason]);
  }
}

interface ProgramFiles {
  isFile: (path: string) => boolean;
  checkExecute: (path: string) => void;
  readLauncher: (path: string) => string | undefined;
}

interface ProgramStart {
  command: string;
  args: readonly string[];
  options: {
    detached?: boolean;
    windowsHide?: boolean;
    windowsVerbatimArguments?: boolean;
    argv0?: string;
    env?: NodeJS.ProcessEnv;
  };
}

function absolute(path: string) {
  return /^[a-z]:[\\/]/i.test(path) || /^[\\/]{2}[^\\/]+[\\/][^\\/]+/.test(path);
}

function extensions(value: string | undefined) {
  return (value?.trim() || ".COM;.EXE;.BAT;.CMD")
    .split(";")
    .map((part) => part.trim())
    .filter((part) => /^\.[\w-]+$/.test(part));
}

export class Programs {
  readonly windows: boolean;
  readonly #files: ProgramFiles;

  readonly trees?: TreePlatform;

  constructor(windows: boolean, files: ProgramFiles, trees?: TreePlatform) {
    this.trees = trees;
    this.windows = windows;
    this.#files = files;
  }

  variable(env: Environment, name: string) {
    if (!this.windows) return env[name];
    const key = name.toUpperCase();
    return Object.entries(env).findLast(([other]) => other.toUpperCase() === key)?.[1];
  }

  environment(...sources: Readonly<Record<string, string>>[]): Record<string, string>;
  environment(...sources: Environment[]): NodeJS.ProcessEnv;
  environment(...sources: Environment[]): NodeJS.ProcessEnv {
    const entries = sources.flatMap((source) => Object.entries(source));
    if (!this.windows) return Object.fromEntries(entries);
    const last = new Map(entries.map((entry) => [entry[0].toUpperCase(), entry]));
    return Object.fromEntries(last.values());
  }

  folders(env: Environment, search: Search = "agent") {
    const path = this.variable(env, "PATH") ?? "";
    if (this.windows)
      return path
        .split(";")
        .map((folder) => folder.replace(/^"([^"]+)"$/, "$1"))
        .filter(absolute);
    return path
      .split(":")
      .filter((folder) => (search === "agent" ? posix.isAbsolute(folder) : folder !== ""));
  }

  find(
    name: string,
    env: Environment,
    search: Search,
    folders: readonly string[] = this.folders(env, search),
  ) {
    if (this.windows) {
      const suffixes = extensions(this.variable(env, "PATHEXT"));
      if (absolute(name)) return this.#windowsFile(name, suffixes);
      if (!name || name === "." || name === ".." || /[\\/:]/.test(name)) return undefined;
      for (const folder of folders) {
        if (!absolute(folder)) continue;
        const file = this.#windowsFile(win32.join(folder, name), suffixes);
        if (file) return file;
      }
      return undefined;
    }
    if (search === "terminal" && name.includes("/")) {
      try {
        this.#files.checkExecute(name);
        return this.#files.isFile(name) ? name : undefined;
      } catch {
        return undefined;
      }
    }
    for (const folder of folders) {
      const file = posix.join(folder, name);
      try {
        if (search === "agent" && !this.#files.isFile(file)) continue;
        this.#files.checkExecute(file);
        return file;
      } catch {
        continue;
      }
    }
    return undefined;
  }

  #windowsFile(path: string, suffixes: string[]) {
    const ext = win32.extname(path).toUpperCase();
    if (ext === ".EXE" || suffixes.some((suffix) => suffix.toUpperCase() === ext)) {
      return this.#files.isFile(path) ? path : undefined;
    }
    for (const suffix of suffixes) {
      if (this.#files.isFile(path + suffix)) return path + suffix;
    }
    return undefined;
  }

  start(
    name: string,
    args: readonly string[],
    env: Environment = process.env,
    cwd?: string,
  ): ProgramStart {
    const start = this.#resolve(name, args, env);
    if (this.windows && cwd && win32.basename(start.command).toLowerCase() === "cmd.exe")
      localFolder(cwd, this);
    return start;
  }

  #resolve(name: string, args: readonly string[], env: Environment): ProgramStart {
    if (!this.windows) return { command: name, args, options: {} };
    const command = this.find(name, env, "agent");
    if (!command) throw Object.assign(new Error("The program was not found."), { code: "ENOENT" });
    const options: ProgramStart["options"] = { windowsHide: true, detached: false };
    if (/\.(exe|com)$/i.test(command)) return { command, args, options };
    if (!/\.(cmd|bat)$/i.test(command)) throw new ProgramRefusal("type");
    const launcher = parseLauncher(
      this.#files.readLauncher(command),
      this.variable(env, "NODE_PATH"),
    );
    if (!launcher) return this.#batch(command, args, env);
    const folder = win32.dirname(command);
    const target = win32.join(folder, launcher.target);
    if (launcher.nodePath !== undefined) {
      options.env = this.environment(env, { NODE_PATH: launcher.nodePath });
    }
    if (launcher.kind === "exe") return { command: target, args, options };
    const node = this.#node(env, launcher.local ? folder : undefined);
    if (!node) return this.#batch(command, args, env);
    return { command: node, args: [...launcher.flags, target, ...args], options };
  }

  #node(env: Environment, folder: string | undefined) {
    if (folder) {
      const local = win32.join(folder, "node.exe");
      if (this.#files.isFile(local)) return local;
    }
    const first = this.find("node", env, "agent");
    if (first && /\.(exe|com)$/i.test(first)) return first;
    for (const directory of this.folders(env)) {
      const candidate = win32.join(directory, "node.exe");
      if (this.#files.isFile(candidate)) return candidate;
    }
    return undefined;
  }

  #batch(command: string, args: readonly string[], env: Environment): ProgramStart {
    const line = [command, ...args].map(batchWord).join(" ");
    const root = this.variable(env, "SystemRoot");
    const interpreter = this.variable(env, "ComSpec");
    const cmd = root && absolute(root) ? win32.join(root, "System32", "cmd.exe") : interpreter;
    if (
      !cmd ||
      !absolute(cmd) ||
      win32.basename(cmd).toLowerCase() !== "cmd.exe" ||
      /["\r\n]/.test(cmd)
    ) {
      throw new ProgramRefusal("interpreter");
    }
    const argv0 = /\s/.test(cmd) ? '"' + cmd + '"' : cmd;
    const words = ["/d", "/s", "/c", '"' + line + '"'];
    if (argv0.length + 1 + words.join(" ").length > maxBatchLength) {
      throw new ProgramRefusal("length");
    }
    return {
      command: cmd,
      args: words,
      options: {
        detached: false,
        windowsHide: true,
        windowsVerbatimArguments: true,
        env: this.environment(env, { NoDefaultCurrentDirectoryInExePath: "1" }),
        ...(argv0 !== cmd && { argv0 }),
      },
    };
  }
}

// With /s /c, cmd removes the outer quotes. When a batch file forwards %*, the C runtime
// treats pairs of backslashes before a closing quote as single backslashes.
function batchWord(word: string) {
  if (/[\r\n"%!]/.test(word) || word.includes("\0")) {
    throw new ProgramRefusal("character");
  }
  let end = word.length;
  while (word[end - 1] === "\\") end--;
  return '"' + word + word.slice(end) + '"';
}

export function isProgramFile(
  path: string,
  stat: (path: string) => Pick<Stats, "isFile"> = statSync,
  lstat: (path: string) => Pick<Stats, "isFile" | "isSymbolicLink"> = lstatSync,
) {
  try {
    return stat(path).isFile();
  } catch (error) {
    // Windows can deny stat on a Store execution alias while allowing lstat on the entry itself.
    if (
      (error as NodeJS.ErrnoException).code !== "EACCES" ||
      !/\\Microsoft\\WindowsApps\\pwsh\.exe$/i.test(path)
    )
      return false;
    try {
      const entry = lstat(path);
      return entry.isFile() || entry.isSymbolicLink();
    } catch {
      return false;
    }
  }
}

export function programsFor(platform: NodeJS.Platform) {
  return new Programs(
    platform === "win32",
    {
      isFile: isProgramFile,
      checkExecute: (path) => accessSync(path, constants.X_OK),
      readLauncher(path) {
        try {
          return statSync(path).size <= 64 * 1024 ? readFileSync(path, "utf8") : undefined;
        } catch {
          return undefined;
        }
      },
    },
    platform === "darwin" ? { members: macGroupPrograms } : undefined,
  );
}
export const programs = programsFor(process.platform);

type Launcher =
  | { kind: "exe"; target: string; nodePath?: string }
  | { kind: "node"; target: string; local: boolean; flags: string[]; nodePath?: string };

function nodeCall(line: string | undefined) {
  if (!line) return;
  const call = /^(?:"([^"]+)"|(node))[ \t]([^"]*)"([^"]+)"[ \t]+%\*$/i.exec(line);
  if (!call || (call[3] && !/[ \t]$/.test(call[3]))) return;
  const flags = call[3].split(/[ \t]+/).filter(Boolean);
  if (!flags.every((flag) => /^--?[\w-]+(?:=[\w./:+,-]+)?$/.test(flag))) return;
  return { program: call[1] ?? call[2], flags, script: call[4] };
}

function parseLauncher(
  source: string | undefined,
  prior: string | undefined,
): Launcher | undefined {
  if (!source || source.includes("\0") || source.includes("\ufffd")) return;
  const lines: string[] = [];
  for (const raw of source.split(/\r?\n/)) {
    if (/[^\S \t]|(?!\t)\p{Cc}/u.test(raw)) return;
    const line = raw.replace(/^[ \t]+/, "");
    if (!line) continue;
    const command = line.replace(/^@/, "");
    if (/^set[ \t]+[^" \t]/i.test(command) && /[ \t]$/.test(command)) return;
    lines.push(command.replace(/[ \t]+$/, ""));
  }
  function take(pattern: RegExp) {
    const match = pattern.exec(lines[0] ?? "");
    if (match) lines.shift();
    return match;
  }
  take(/^echo[ \t]+off$/i);
  const subroutine = take(/^goto[ \t]+start$/i);
  if (subroutine) {
    if (
      !take(/^:find_dp0$/i) ||
      !take(/^set[ \t]+dp0=%~dp0$/i) ||
      !take(/^exit[ \t]+\/b$/i) ||
      !take(/^:start$/i) ||
      !take(/^setlocal$/i) ||
      !take(/^call[ \t]+:find_dp0$/i)
    )
      return;
  } else {
    take(/^setlocal$/i);
  }
  let nodePath: string | undefined;
  if (take(/^if[ \t]+not[ \t]+defined[ \t]+node_path[ \t]*\($/i)) {
    nodePath = take(/^set[ \t]+"node_path=([^"%!\t]+)"$/i)?.[1];
    if (
      !nodePath ||
      !take(/^\)[ \t]*else[ \t]*\($/i) ||
      take(/^set[ \t]+"node_path=([^"%!\t]+);%node_path%"$/i)?.[1] !== nodePath ||
      !take(/^\)$/)
    )
      return;
    if (prior) nodePath += ";" + prior;
  } else {
    const literal = take(/^set[ \t]+"node_path=([^"%!\t]+)"$/i);
    if (literal) nodePath = literal[1];
  }
  const prefix = subroutine ? "%dp0%" : "%~dp0";
  function relative(path: string) {
    if (!path.toLowerCase().startsWith(prefix)) return;
    const rest = path.slice(prefix.length).replace(/^[\\/]/, "");
    if (!rest || /^[\\/]/.test(rest) || /[:"%!\t]/.test(rest)) return;
    return rest;
  }
  const condition = take(/^if[ \t]+exist[ \t]+"([^"]+)"[ \t]*\($/i);
  if (!condition) {
    if (lines.length !== 1) return;
    const native = take(/^"([^"]+\.exe)"[ \t]+%\*$/i);
    if (native) {
      const target = relative(native[1]);
      return target ? { kind: "exe", target, nodePath } : undefined;
    }
    const call = nodeCall(lines[0]);
    if (call?.program.toLowerCase() !== "node") return;
    const target = relative(call.script);
    if (target) return { kind: "node", target, local: false, flags: call.flags, nodePath };
    return;
  }
  if (relative(condition[1])?.toLowerCase() !== "node.exe") return;
  const assign = take(/^set[ \t]+"_prog=([^"]+)"$/i);
  const invoke = assign ? undefined : nodeCall(lines.shift());
  if ((assign?.[1] ?? invoke?.program) !== condition[1] || !take(/^\)[ \t]*else[ \t]*\($/i)) return;
  if (assign && !take(/^set[ \t]+"_prog=node"$/i)) return;
  if (invoke) take(/^setlocal$/i);
  take(/^set[ \t]+pathext=%pathext:;\.js;=;%$/i);
  let call;
  if (assign) {
    if (!take(/^\)$/)) return;
    const line = lines
      .shift()
      ?.replace(
        /^endlocal[ \t]*&[ \t]*goto[ \t]+#_undefined_#[ \t]+2>nul[ \t]+\|\|[ \t]+title[ \t]+%comspec%[ \t]+&[ \t]+/i,
        "",
      );
    call = nodeCall(line);
    if (call?.program.toLowerCase() !== "%_prog%") return;
  } else {
    call = nodeCall(lines.shift());
    if (
      call?.program.toLowerCase() !== "node" ||
      !invoke ||
      call.script !== invoke.script ||
      call.flags.join(" ") !== invoke.flags.join(" ") ||
      !take(/^\)$/)
    )
      return;
  }
  const target = relative(call.script);
  if (target && lines.length === 0)
    return { kind: "node", target, local: true, flags: call.flags, nodePath };
}
