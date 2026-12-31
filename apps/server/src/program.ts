import { accessSync, constants, readFileSync, statSync } from "node:fs";
import { posix, win32 } from "node:path";

type Environment = Readonly<Record<string, string | undefined>>;
type Search = "agent" | "terminal";

/** The longest command line cmd.exe accepts, in characters. */
const maxBatchLength = 8191;

interface ProgramFiles {
  isFile: (path: string) => boolean;
  checkExecute: (path: string) => void;
  readLauncher: (path: string) => string | undefined;
}

interface ProgramStart {
  command: string;
  args: readonly string[];
  options: {
    windowsHide?: boolean;
    windowsVerbatimArguments?: boolean;
    argv0?: string;
    env?: Record<string, string>;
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

  constructor(windows: boolean, files: ProgramFiles) {
    this.windows = windows;
    this.#files = files;
  }

  variable(env: Environment, name: string) {
    if (!this.windows) return env[name];
    const key = name.toUpperCase();
    return Object.entries(env).findLast(([other]) => other.toUpperCase() === key)?.[1];
  }

  environment(...sources: Readonly<Record<string, string>>[]): Record<string, string> {
    const entries = sources.flatMap((source) => Object.entries(source));
    if (!this.windows) return Object.fromEntries(entries);
    const last = new Map(entries.map((entry) => [entry[0].toUpperCase(), entry]));
    return Object.fromEntries(last.values());
  }

  folders(env: Environment, search: Search = "agent") {
    const path = this.variable(env, "PATH") ?? "";
    if (this.windows) return path.split(";").filter(absolute);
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
    if (ext) {
      return suffixes.some((suffix) => suffix.toUpperCase() === ext) && this.#files.isFile(path)
        ? path
        : undefined;
    }
    for (const suffix of suffixes) {
      if (this.#files.isFile(path + suffix)) return path + suffix;
    }
    return undefined;
  }

  start(
    name: string,
    args: readonly string[],
    env: Readonly<Record<string, string>>,
  ): ProgramStart {
    if (!this.windows) return { command: name, args, options: {} };
    const command = this.find(name, env, "agent");
    if (!command) throw new Error("Cannot start the agent because its program was not found.");
    const options: ProgramStart["options"] = { windowsHide: true };
    if (/\.(exe|com)$/i.test(command)) return { command, args, options };
    if (!/\.(cmd|bat)$/i.test(command))
      throw new Error("Cannot start this type of Windows program.");
    const launcher = parseLauncher(this.#files.readLauncher(command));
    if (launcher) {
      const target = win32.join(win32.dirname(command), launcher.target);
      if (launcher.kind === "exe") return { command: target, args, options };
      const local = win32.join(win32.dirname(command), "node.exe");
      const node =
        launcher.local && this.#files.isFile(local) ? local : this.find("node", env, "agent");
      if (!node || !/\.(exe|com)$/i.test(node)) {
        throw new Error("Cannot start the agent because its Node executable was not found.");
      }
      if (launcher.nodePath) {
        const existing = this.variable(env, "NODE_PATH");
        const suffix = existing ? ";" + existing : "";
        options.env = this.environment(env, { NODE_PATH: launcher.nodePath + suffix });
      }
      return { command: node, args: [target, ...args], options };
    }
    return this.#batch(command, args, env);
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
      throw new Error(
        "Cannot start a batch file without an absolute path to cmd.exe from SystemRoot or ComSpec.",
      );
    }
    const argv0 = /\s/.test(cmd) ? '"' + cmd + '"' : cmd;
    const words = ["/d", "/s", "/c", '"' + line + '"'];
    if (argv0.length + 1 + words.join(" ").length > maxBatchLength) {
      throw new Error("The command line is too long for a Windows batch file.");
    }
    return {
      command: cmd,
      args: words,
      options: {
        windowsHide: true,
        windowsVerbatimArguments: true,
        ...(argv0 !== cmd && { argv0 }),
      },
    };
  }
}

// With /s /c, cmd removes the outer pair of quotes. Inside each quoted word a backslash
// is literal, but percent and delayed expansion can still substitute variables.
function batchWord(word: string) {
  if (/[\r\n"%!]/.test(word) || word.includes("\0")) {
    throw new Error("Cannot pass a line break, NUL, double quote, % or ! to a Windows batch file.");
  }
  return '"' + word + '"';
}

export const programs = new Programs(process.platform === "win32", {
  isFile(path) {
    try {
      return statSync(path).isFile();
    } catch {
      return false;
    }
  },
  checkExecute: (path) => accessSync(path, constants.X_OK),
  readLauncher(path) {
    try {
      return statSync(path).size <= 64 * 1024 ? readFileSync(path, "utf8") : undefined;
    } catch {
      return undefined;
    }
  },
});

type Launcher =
  | { kind: "exe"; target: string }
  | { kind: "node"; target: string; local: boolean; nodePath?: string };

function parseLauncher(source: string | undefined): Launcher | undefined {
  if (!source || source.includes("\0") || source.includes("\ufffd")) return;
  const lines = source
    .split(/\r?\n/)
    .map((line) => line.trim().replace(/^@/, ""))
    .filter(Boolean);
  function take(pattern: RegExp) {
    const match = pattern.exec(lines[0] ?? "");
    if (match) lines.shift();
    return match;
  }
  take(/^echo\s+off$/i);
  const subroutine = take(/^goto\s+start$/i);
  if (subroutine) {
    if (
      !take(/^:find_dp0$/i) ||
      !take(/^set\s+dp0=%~dp0$/i) ||
      !take(/^exit\s+\/b$/i) ||
      !take(/^:start$/i) ||
      !take(/^setlocal$/i) ||
      !take(/^call\s+:find_dp0$/i)
    )
      return;
  } else {
    take(/^setlocal$/i);
  }
  let nodePath: string | undefined;
  if (take(/^if\s+not\s+defined\s+node_path\s*\($/i)) {
    nodePath = take(/^set\s+"node_path=([^"%!]+)"$/i)?.[1];
    if (
      !nodePath ||
      !take(/^\)\s*else\s*\($/i) ||
      take(/^set\s+"node_path=([^"%!]+);%node_path%"$/i)?.[1] !== nodePath ||
      !take(/^\)$/)
    )
      return;
  }
  const prefix = subroutine ? "%dp0%" : "%~dp0";
  function relative(path: string) {
    if (!path.toLowerCase().startsWith(prefix)) return;
    const rest = path.slice(prefix.length).replace(/^[\\/]/, "");
    if (!rest || /^[\\/]/.test(rest) || /[:"%!]/.test(rest)) return;
    return rest;
  }
  const condition = take(/^if\s+exist\s+"([^"]+)"\s*\($/i);
  if (!condition) {
    if (lines.length !== 1 || nodePath) return;
    const call = take(/^(?:(node|"node")\s+)?"([^"]+)"\s+%\*$/i);
    if (!call) return;
    const target = relative(call[2]);
    if (!target) return;
    if (call[1]) return { kind: "node", target, local: false };
    if (/\.exe$/i.test(target)) return { kind: "exe", target };
    return;
  }
  if (relative(condition[1])?.toLowerCase() !== "node.exe") return;
  const assign = take(/^set\s+"_prog=([^"]+)"$/i);
  const invoke = assign ? undefined : take(/^"([^"]+)"\s+"([^"]+)"\s+%\*$/);
  if ((assign ?? invoke)?.[1] !== condition[1] || !take(/^\)\s*else\s*\($/i)) return;
  if (assign && !take(/^set\s+"_prog=node"$/i)) return;
  take(/^set\s+pathext=%pathext:;\.js;=;%$/i);
  let script: string | undefined;
  if (assign) {
    if (!take(/^\)$/)) return;
    script = take(
      /^(?:endlocal\s*&\s*goto #_undefined_# 2>nul \|\| title %comspec% & )?"%_prog%"\s+"([^"]+)"\s+%\*$/i,
    )?.[1];
  } else {
    script = take(/^(?:node|"node")\s+"([^"]+)"\s+%\*$/i)?.[1];
    if (script !== invoke?.[2] || !take(/^\)$/)) return;
  }
  const target = script && relative(script);
  if (target && lines.length === 0) return { kind: "node", target, local: true, nodePath };
}
