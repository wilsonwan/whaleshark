import {
  compareVersions,
  parseVersion,
  type ServerVersion,
} from "../apps/server/src/bundle/version.ts";
import { readNightlies, usedTags } from "./nightly-releases.ts";
import type { Runner } from "./release-command.ts";
import { isReleaseVersion, parseNightly } from "./release-manifest.ts";
import { androidVersionCode, publishedVersion, releaseVersion } from "./release-version.ts";

const order = (a: string, b: string) => compareVersions(parseVersion(a)!, parseVersion(b)!);
const newest = (versions: string[]) => versions.toSorted(order).at(-1);

function nextPatch({ major, minor, patch }: ServerVersion) {
  return releaseVersion(`${major}.${minor}.${Number(patch) + 1}`);
}

/**
 * The version of the next nightly built from a checkout at `repository`, given the tags of the
 * versions already used. Throws when it would not be newer than every published nightly, both by its
 * version and by its Android version code.
 */
export function nextNightly(repository: string, tags: readonly string[], now: Date) {
  const versions = tags
    .filter((tag) => tag.startsWith("v"))
    .map((tag) => tag.slice(1))
    .filter(isReleaseVersion);
  const nightlies = versions.filter((version) => parseNightly(version));
  const stable = newest(versions.filter((version) => !parseNightly(version)));
  const base =
    stable !== undefined && order(stable, releaseVersion(repository)) >= 0
      ? nextPatch(parseVersion(stable)!)
      : repository;
  const date = now.toISOString().slice(0, 10).replaceAll("-", "");
  const used = nightlies
    .map((version) => parseNightly(version)!)
    .filter((nightly) => nightly.date === date)
    .map((nightly) => nightly.number);
  const number = Math.max(0, ...used) + 1;
  if (number > 99) throw new Error(`There are already 99 nightly builds for ${date}.`);
  const version = publishedVersion(`${base}-nightly.${date}.${number}`);
  const older = nightlies.find(
    (published) =>
      order(version, published) <= 0 ||
      androidVersionCode(version) <= androidVersionCode(published),
  );
  if (older !== undefined)
    throw new Error(`${version} is not newer than the published nightly ${older}.`);
  return version;
}

/** The next version by what GitHub holds now. A version that `nightly.json` names is never used again. */
export function readNextNightly(repository: string, now: Date, run?: Runner) {
  return nextNightly(repository, usedTags(readNightlies(run)), now);
}
