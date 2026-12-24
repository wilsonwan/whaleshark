import { cloneAddress } from "./clones.ts";

const maxAddressLength = 2048;
const defaultPorts = { https: "443", ssh: "22" } as const;
const secureShellOfGitHub = "ssh.github.com";

/** An address in its parts. Only `https` and `ssh`, and never with a password or a token. */
export interface RemoteAddress {
  scheme: "https" | "ssh";
  /** The SSH user. Undefined when the address names none, and for `https`. */
  user?: string;
  /** In small letters. An IPv6 address keeps its brackets. */
  host: string;
  /** Undefined for the usual one. */
  port?: string;
  /** Without a slash in front. */
  path: string;
  /** Whether the path begins in the home folder of the SSH user, as in `git@host:path`. */
  fromHome?: true;
}

const never = /[\p{Cs}\p{Cc}\s\\]/u;
const windowsDrive = /^[a-z]:/i;
const withScheme = /^(https|ssh):\/\/([^/?#]*)\/([^?#]*)/i;
const withoutScheme = /^(?:([^@/:]+)@)?(\[[^\]]+\]|[^@/:]+):(?!\/\/)(.+)$/u;
const hostAndPort = /^(\[[^\]]+\]|[^:]+)(?::(\d+))?$/;

function readParts(remote: string): RemoteAddress | null {
  const full = withScheme.exec(remote);
  if (full) {
    const scheme = full[1]!.toLowerCase() as "https" | "ssh";
    const at = full[2]!.lastIndexOf("@");
    const place = hostAndPort.exec(full[2]!.slice(at + 1));
    if (!place) return null;
    const user = scheme === "ssh" && at > 0 ? full[2]!.slice(0, at).split(":")[0] : undefined;
    return {
      scheme,
      ...(user && { user }),
      host: place[1]!.toLowerCase(),
      ...(place[2] && place[2] !== defaultPorts[scheme] && { port: place[2] }),
      path: full[3]!.replace(/^\/+/, ""),
    };
  }
  const short = withoutScheme.exec(remote);
  if (!short || /^[^/]*@/.test(short[3]!)) return null;
  const path = short[3]!;
  return {
    scheme: "ssh",
    ...(short[1] && { user: short[1] }),
    host: short[2]!.toLowerCase(),
    path: path.replace(/^\/+/, ""),
    ...(path.startsWith("/") ? {} : { fromHome: true }),
  };
}

export function writeAddress(address: RemoteAddress): string {
  const { scheme, user, host, port, path, fromHome } = address;
  const from = user ? `${user}@` : "";
  if (fromHome && !port) return `${from}${host}:${path}`;
  return `${scheme}://${from}${host}${port ? `:${port}` : ""}/${path}`;
}

/**
 * Takes the address of a repository apart, as Git keeps it or as another computer tells it. What
 * is a secret, or may be one, is left out: all that stands before the host of an `https` address,
 * the password of an SSH user, and what follows `?` or `#`. Null for anything but an `https` or
 * `ssh` address that `cloneAddress` allows once it is written again.
 */
export function readAddress(remote: string): RemoteAddress | null {
  if (remote.length > maxAddressLength || never.test(remote) || windowsDrive.test(remote))
    return null;
  const parts = readParts(remote);
  if (!parts || parts.path.replace(/\/+$/, "") === "") return null;
  return "error" in cloneAddress(writeAddress(parts)) ? null : parts;
}

/** The address of a repository without its secrets, or null for one that `readAddress` refuses. */
export function cleanAddress(remote: string): string | null {
  const parts = readAddress(remote);
  return parts && writeAddress(parts);
}

/**
 * What two addresses of one repository have in common: its host and path. The way there, its port
 * and its user do not count, nor does `.git` at the end. Only github.com is known to take capital
 * and small letters for the same.
 */
export function addressKey({ host, path }: Pick<RemoteAddress, "host" | "path">): string {
  const place = host === secureShellOfGitHub ? "github.com" : host;
  const own = path.replace(/^\/+|\/+$/g, "").replace(/\.git$/, "");
  return `${place}/${place === "github.com" ? own.toLowerCase() : own}`;
}

/**
 * The same repository over the other way, or null when nobody can tell it: a port is of one way
 * only, and so is an IPv6 address without a certificate.
 */
export function otherWay(address: RemoteAddress): RemoteAddress | null {
  const { scheme, host, port, path } = address;
  if (port || host.startsWith("[")) return null;
  return scheme === "https"
    ? { scheme: "ssh", user: "git", host, path, fromHome: true }
    : { scheme: "https", host, path };
}
