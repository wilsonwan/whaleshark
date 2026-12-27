import { readdir, readFile, readlink, stat } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";
import { isSystemError } from "./exit.ts";
import type { CliConversation } from "./cli-conversations.ts";

type Program = {
  pid: number;
  name: string;
  args: readonly string[];
  cwd?: string;
  threads?: Set<string>;
};

function file(path: string) {
  return path
    .split(/[/\\]/u)
    .at(-1)!
    .replace(/\.(?:exe|cmd|[cm]?js)$/iu, "")
    .toLowerCase();
}

const runtimes = new Set(["node", "nodejs", "bun"]);
const nodeOptionsWithValue = new Set([
  "-r",
  "--require",
  "--import",
  "--loader",
  "--experimental-loader",
  "-C",
  "--conditions",
  "--env-file",
  "--env-file-if-exists",
]);

export function cliProgram(command: string, args: readonly string[]) {
  let name = file(command);
  if (runtimes.has(name)) {
    let index = 0;
    while (args[index]?.startsWith("-")) {
      const option = args[index++]!;
      if (option === "--") break;
      if (name !== "bun" && nodeOptionsWithValue.has(option)) index++;
    }
    if (name === "bun" && args[index] === "run") index++;
    const script = args[index] ?? "";
    name = /[/\\]pi-coding-agent[/\\]dist[/\\]cli\.js$/u.test(script) ? "pi" : file(script);
    args = args.slice(index + 1);
  }
  return { name: name === "pi-coding-agent" ? "pi" : name, args };
}

function program(pid: number, argv: string[], names: Set<string>): Program | undefined {
  const { name, args } = cliProgram(argv[0] ?? "", argv.slice(1));
  if (!name || !names.has(name)) return;
  if (
    args.some((arg) => ["--version", "app-server", "serve", "--acp", "acp"].includes(arg)) ||
    (name === "grok" && args.includes("stdio")) ||
    (name === "pi" && args.includes("rpc"))
  )
    return;
  return { pid, name, args };
}

async function linux(names: Set<string>) {
  const pids = (await readdir("/proc")).filter((pid) => /^\d+$/u.test(pid));
  if (!pids.includes(String(process.pid))) return;
  const found: (Program | undefined)[] = [];
  async function inspect(pid: string) {
    const dir = "/proc/" + pid;
    if ((await stat(dir)).uid !== process.getuid?.()) return;
    const command = await readFile(dir + "/cmdline", "utf8").catch(async () =>
      (await readFile(dir + "/comm", "utf8")).trim(),
    );
    const argv = command.split("\0").filter(Boolean);
    if (argv.length === 1 && runtimes.has(file(argv[0]!))) {
      found.push(undefined);
      return;
    }
    const entry = program(Number(pid), argv, names);
    if (!entry) return;
    found.push(entry);
    entry.cwd = await readlink(dir + "/cwd").catch(() => undefined);
    if (entry.name === "codex") {
      const folder = dir + "/fd/";
      const files = await readdir(folder).catch(() => []);
      const threads = new Set<string>();
      for (const fd of files) {
        const target = await readlink(folder + fd).catch(() => "");
        const id =
          /([\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12})(?:\.jsonl(?:\.lock)?|\.lock)$/iu.exec(
            target,
          )?.[1];
        if (id) threads.add(id);
      }
      if (threads.size) entry.threads = threads;
    }
  }
  for (let i = 0; i < pids.length; i += 32)
    await Promise.all(
      pids.slice(i, i + 32).map((pid) =>
        inspect(pid).catch((error: unknown) => {
          if (isSystemError(error) && (error.code === "ENOENT" || error.code === "ESRCH")) return;
          found.push(undefined);
        }),
      ),
    );
  return found;
}

export async function cliProcesses(commands: string[]) {
  if (!commands.length || process.platform !== "linux") return;
  return linux(new Set(commands.map(file))).catch(() => undefined);
}

function option(args: readonly string[], keys: string[]) {
  for (const [index, arg] of args.entries()) {
    if (keys.includes(arg)) {
      const value = args[index + 1];
      if (value && !value.startsWith("-")) return value;
    }
    const at = arg.indexOf("=");
    if (at > 0 && keys.includes(arg.slice(0, at))) return arg.slice(at + 1);
  }
  return undefined;
}

export function active(
  row: CliConversation,
  command: string,
  path: string,
  programs: (Program | undefined)[] | undefined,
) {
  if (row.active !== undefined) return row.active;
  let unknown = !programs;
  const name = file(command);
  for (const entry of programs ?? []) {
    if (!entry) {
      unknown = true;
      continue;
    }
    if (entry.name !== name) continue;
    const { args, cwd, threads } = entry;
    if (threads) {
      if (threads.has(row.reference)) return true;
      continue;
    }
    const live = row.sessions?.get(entry.pid);
    if (live) {
      if (live === row.reference) return true;
      continue;
    }
    const selected = option(
      args,
      name === "codex" ? ["resume"] : ["--resume", "--session", "--session-id", "-r", "-s"],
    );
    if (selected) {
      if (
        selected === row.reference ||
        selected === row.log ||
        selected.endsWith("_" + row.reference + ".jsonl") ||
        (row.log && cwd && resolve(cwd, selected) === row.log)
      )
        return true;
      continue;
    }
    if (args.includes("--print") || ((name === "claude" || name === "pi") && args.includes("-p")))
      continue;
    if (args.includes(row.reference) || (row.log && args.includes(row.log))) return true;
    const cd = option(args, ["--cd", "--cwd", "-C"]);
    const folder = cd ? (cwd || isAbsolute(cd) ? resolve(cwd ?? "", cd) : undefined) : cwd;
    if (
      folder === path ||
      folder === row.folder ||
      args.includes(path) ||
      args.includes(row.folder)
    )
      return true;
    if (!folder) unknown = true;
  }
  return unknown && Date.now() - row.updated < 120000;
}
