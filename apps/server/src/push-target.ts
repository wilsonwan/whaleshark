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

/** Whether Git may read this address as another one. */
function rewritten(config: string, address: string): boolean {
  return [...config.matchAll(/insteadof\s*=\s*"?([^"\s]*)/gi)].some(([, start = ""]) =>
    address.startsWith(start),
  );
}

/**
 * "GitHub" when a push from the folder to the remote goes there for certain, and otherwise
 * undefined. Git's own files are read, which takes well under a millisecond, because a request
 * is shown in the moment it arrives.
 */
export function pushTarget(folder: string, remote: string, home = homedir()): string | undefined {
  const git = gitFolder(folder);
  const config = git && text(join(git, "config"));
  if (!config || /pushurl|^\s*\[include|worktreeconfig|\\/im.test(config)) return undefined;
  const sections = config.split(/^(?=\s*\[)/m).filter((section) => /^\s*\[remote/i.test(section));
  const names = sections.map((section) => /^\s*\[remote "([^"]+)"\]\s*$/m.exec(section)?.[1]);
  if (names.includes(undefined)) return undefined;
  const own = sections.filter((_, index) => names[index] === remote);
  const addresses = [...(own[0] ?? "").matchAll(/^\s*url\s*=\s*(.*?)\s*$/gim)].map(
    ([, address = ""]) => address,
  );
  const [address = ""] = addresses;
  if (own.length !== 1 || addresses.length !== 1 || !gitHub.test(address)) return undefined;
  const configs = [
    config,
    text(join(home, ".gitconfig")) ?? "",
    text(join(home, ".config", "git", "config")) ?? "",
  ];
  return configs.some((each) => rewritten(each, address)) ? undefined : "GitHub";
}
