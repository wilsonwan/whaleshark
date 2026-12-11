/** A version of the server: a SemVer core and pre-release, and the build that follows `+`. */
export interface ServerVersion {
  major: string;
  minor: string;
  patch: string;
  prerelease: readonly string[];
  build: string | undefined;
}

const numeric = /^(?:0|[1-9][0-9]*)$/;
const identifier = /^(?:0|[1-9][0-9]*|[0-9]*[A-Za-z-][0-9A-Za-z-]*)$/;
const core = /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(?:-(.+))?$/;

/** The id that `--build` appends to a version after `+`. */
export const buildIdPattern = /^[0-9A-Za-z.-]{1,40}$/;

/**
 * Reads a version: a SemVer version without its build metadata, then optionally `+` and a build
 * of `[0-9A-Za-z.-]`. Returns undefined when the text is not one.
 */
export function parseVersion(text: string): ServerVersion | undefined {
  const plus = text.indexOf("+");
  const build = plus === -1 ? undefined : text.slice(plus + 1);
  if (build !== undefined && !/^[0-9A-Za-z.-]+$/.test(build)) return undefined;
  const match = core.exec(plus === -1 ? text : text.slice(0, plus));
  if (!match) return undefined;
  const [, major = "", minor = "", patch = "", pre] = match;
  const prerelease = pre === undefined ? [] : pre.split(".");
  if (!prerelease.every((part) => identifier.test(part))) return undefined;
  return { major, minor, patch, prerelease, build };
}

/**
 * Compares two versions by SemVer precedence: negative when `a` is older, positive when it is
 * newer, and 0 when they have the same precedence. The build is ignored.
 */
export function compareVersions(a: ServerVersion, b: ServerVersion): number {
  return (
    compareNumbers(a.major, b.major) ||
    compareNumbers(a.minor, b.minor) ||
    compareNumbers(a.patch, b.patch) ||
    comparePrereleases(a.prerelease, b.prerelease)
  );
}

function compareNumbers(a: string, b: string): number {
  return a.length - b.length || (a < b ? -1 : a > b ? 1 : 0);
}

function comparePrereleases(a: readonly string[], b: readonly string[]): number {
  if (a.length === 0 || b.length === 0) return b.length - a.length;
  for (let index = 0; index < Math.min(a.length, b.length); index++) {
    const order = compareIdentifiers(a[index] ?? "", b[index] ?? "");
    if (order !== 0) return order;
  }
  return a.length - b.length;
}

function compareIdentifiers(a: string, b: string): number {
  const aNumeric = numeric.test(a);
  const bNumeric = numeric.test(b);
  if (aNumeric && bNumeric) return compareNumbers(a, b);
  if (aNumeric !== bNumeric) return aNumeric ? -1 : 1;
  return a < b ? -1 : a > b ? 1 : 0;
}
