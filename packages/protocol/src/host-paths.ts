export type HostPathKind = "posix" | "drive" | "unc";

interface Root {
  kind: HostPathKind;
  length: number;
  separator: string;
}

const posixRoot: Root = { kind: "posix", length: 1, separator: "/" };
const driveRoot = /^(?:\\\\\?\\)?[A-Za-z]:([/\\])/;
const shareRoot = /^\\\\(?:\?[/\\]UNC[/\\]|(?![?.][/\\]))[^/\\]+([/\\])[^/\\]+/i;
const longPrefix = "\\\\?\\";
const longSharePrefix = longPrefix + "unc\\";

function hostRoot(path: string): Root | undefined {
  if (path.startsWith("/")) return posixRoot;
  if (path.startsWith(longPrefix) && /[/\\]\.{1,2}(?:[/\\]|$)/.test(path)) return undefined;
  const drive = driveRoot.exec(path);
  if (drive) return { kind: "drive", length: drive[0].length, separator: drive[1] };
  const share = shareRoot.exec(path);
  if (share) return { kind: "unc", length: share[0].length, separator: share[1] };
  return undefined;
}

export function hostPathKind(path: string): HostPathKind | undefined {
  return hostRoot(path)?.kind;
}

function comparisonKey(path: string, kind: HostPathKind | undefined) {
  if (kind === undefined || kind === "posix") return path;
  let key = path.replaceAll("/", "\\").toLowerCase();
  if (key.startsWith(longSharePrefix)) key = "\\\\" + key.slice(longSharePrefix.length);
  else if (key.startsWith(longPrefix)) key = key.slice(longPrefix.length);
  let end = key.length;
  while (end > 3 && key[end - 1] === "\\") end--;
  return key.slice(0, end);
}

/** For comparison only. Keep the original path for storage and display. */
export function hostPathKey(path: string): string {
  return comparisonKey(path, hostPathKind(path));
}

/** Both paths must already be resolved. Dot parts and repeated separators are compared literally. */
export function isInsideHostFolder(path: string, folder: string): boolean {
  const kind = hostPathKind(folder);
  if (hostPathKind(path) !== kind) return false;
  const key = comparisonKey(path, kind);
  const parent = comparisonKey(folder, kind);
  const separator = kind === "drive" || kind === "unc" ? "\\" : "/";
  return key === parent || key.startsWith(parent.endsWith(separator) ? parent : parent + separator);
}

function lastPart(path: string) {
  const root = hostRoot(path);
  const limit = root?.length ?? 0;
  const separator = root && root.kind !== "posix" ? /[/\\]/ : /\//;
  let end = path.length;
  while (end > limit && separator.test(path[end - 1])) end--;
  let start = end;
  while (start > limit && !separator.test(path[start - 1])) start--;
  let parent = start;
  while (parent > limit && separator.test(path[parent - 1])) parent--;
  return { name: path.slice(start, end), parent: start === end ? null : path.slice(0, parent) };
}

/** A root has no last part and gives the empty string. */
export function hostBasename(path: string): string {
  return lastPart(path).name;
}

export function hostParent(path: string): string | null {
  return lastPart(path).parent;
}

export function joinHostPath(folder: string, ...parts: string[]): string {
  const root = hostRoot(folder);
  const windows = root?.kind === "drive" || root?.kind === "unc";
  const endsWithSeparator = windows ? /[/\\]$/ : /\/$/;
  const long = windows && folder.startsWith(longPrefix);
  const separator = long ? "\\" : (root?.separator ?? "/");
  let path = long ? folder.replaceAll("/", "\\") : folder;
  for (const part of parts) {
    if (!endsWithSeparator.test(path)) path += separator;
    path += windows ? part.replaceAll(/[/\\]/g, separator) : part;
  }
  return path;
}

const deviceName = /^(?:CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|(?:COM|LPT)[1-9¹²³]) *(?:\.|$)/i;

export function unusableWindowsName(name: string): boolean {
  if (name === "" || deviceName.test(name) || /[. ]$|[<>:"/\\|?*]/.test(name)) return true;
  for (const character of name) if (character.charCodeAt(0) < 32) return true;
  return false;
}
