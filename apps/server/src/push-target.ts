import { readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";

const maxConfigBytes = 256 * 1024;
const maxDepth = 64;
const gitHub =
  /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/;

function text(path: string): string | undefined {
  try {
    const { size } = statSync(path);
    return size <= maxConfigBytes ? readFileSync(path, "utf8") : undefined;
  } catch {
    return undefined;
  }
}

function isMissing(path: string): boolean {
  try {
    return statSync(path, { throwIfNoEntry: false }) === undefined;
  } catch {
    return false;
  }
}

function isFolder(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function gitFolder(folder: string): string | undefined {
  let at = resolve(folder);
  for (let depth = 0; depth < maxDepth; depth++) {
    const dot = join(at, ".git");
    if (isFolder(dot)) return dot;
    const pointed = /^gitdir: (.+)$/m.exec(text(dot) ?? "")?.[1];
    if (pointed) {
      const own = resolve(at, pointed);
      const common = text(join(own, "commondir"))?.trim();
      return common ? resolve(own, common) : own;
    }
    const above = dirname(at);
    if (above === at) return undefined;
    at = above;
  }
  return undefined;
}

type Environment = Readonly<Record<string, string | undefined>>;

/** Git is built with one of these as the file for the whole computer, and does not say which. */
function systemFiles(env: Environment): string[] {
  if (process.platform !== "win32")
    return ["/etc/gitconfig", "/usr/local/etc/gitconfig", "/opt/homebrew/etc/gitconfig"];
  const within = (folder: string | undefined, ...path: string[]) =>
    folder ? [join(folder, ...path)] : [];
  return [
    ...within(env.PROGRAMDATA, "Git", "config"),
    ...within(env.PROGRAMFILES, "Git", "etc", "gitconfig"),
    ...within(env["PROGRAMFILES(X86)"], "Git", "etc", "gitconfig"),
    ...within(env.LOCALAPPDATA, "Programs", "Git", "etc", "gitconfig"),
  ];
}

const personalFiles = (home: string, env: Environment) => [
  join(home, ".gitconfig"),
  join(home, ".config", "git", "config"),
  ...(env.XDG_CONFIG_HOME ? [join(env.XDG_CONFIG_HOME, "git", "config")] : []),
];

const namesOtherSettings = (env: Environment) =>
  Object.keys(env).some((name) =>
    /^GIT_(?:CONFIG|DIR$|COMMON_DIR$|WORK_TREE$|SSH(?:_COMMAND)?$)/i.test(name),
  );

/** Settings of any Git file that can change where a push lands, or that point to more settings. */
const redirects =
  /\[\s*include|pushurl|sshcommand|worktreeconfig|followtags|recursesubmodules|default\s*=\s*"?(?:upstream|tracking)|(?:url|insteadof)\s*=.*\\/i;

/** Whether Git may read this address as another one. */
function rewritten(config: string, address: string): boolean {
  return [...config.matchAll(/insteadof\s*=\s*"?([^"\s]*)/gi)].some(([, start = ""]) =>
    address.startsWith(start),
  );
}

const harmlessKeys = new Set(["fetch", "gh-resolved", "prune", "prunetags", "tagopt"]);

/** The one address of a remote whose section holds nothing else that matters to a push. */
function addressOf(config: string, remote: string): string | undefined {
  const sections = config.split(/^(?=[^\S\n]*\[)/m).filter((each) => /^\s*\[remote/i.test(each));
  if (sections.length !== config.match(/\[\s*remote/gi)?.length) return undefined;
  const names = sections.map((each) => /^\s*\[remote "([^"]+)"\]\s*$/m.exec(each)?.[1]);
  if (names.includes(undefined)) return undefined;
  const [own, ...others] = sections.filter((_, index) => names[index] === remote);
  if (own === undefined || others.length) return undefined;
  const addresses: string[] = [];
  for (const line of own.trim().split("\n").slice(1)) {
    const setting = line.trim();
    if (setting === "" || /^[#;]/.test(setting)) continue;
    const [, key = "", value = ""] = /^([a-z-]+)\s*=\s*(\S.*)$/i.exec(setting) ?? [];
    if (key.toLowerCase() === "url") addresses.push(value);
    else if (!harmlessKeys.has(key.toLowerCase())) return undefined;
  }
  return addresses.length === 1 ? addresses[0] : undefined;
}

interface Computer {
  home?: string;
  env?: Environment;
  system?: readonly string[];
}

/**
 * Where a push of a branch to the same branch of the remote goes: "GitHub", or the name of the
 * remote when it is another place. Undefined when Git's settings may send it to another place or
 * branch, or cannot all be read. Git's own files are read, which takes well under a millisecond,
 * because a request is shown in the moment it arrives.
 */
export function pushTarget(
  folder: string,
  remote: string,
  { env = process.env, home = env.HOME || homedir(), system = systemFiles(env) }: Computer = {},
): string | undefined {
  const git = gitFolder(folder);
  const config = git && text(join(git, "config"));
  if (!config || config.includes("\\") || namesOtherSettings(env)) return undefined;
  const address = addressOf(config, remote);
  if (address === undefined) return undefined;
  const others = [...personalFiles(home, env), ...system]
    .filter((path) => !isMissing(path))
    .map(text);
  if (others.some((each) => each === undefined || /\[\s*remote/i.test(each))) return undefined;
  for (const each of [config, ...others])
    if (each && (redirects.test(each) || rewritten(each, address))) return undefined;
  return gitHub.test(address) ? "GitHub" : remote;
}
