import { releaseHistory, runCommand, type ListedRelease, type Runner } from "./release-command.ts";
import { compareNightlies, parseNightly } from "./release-manifest.ts";

export const feedTag = "nightly-feed";
export const pointerName = "nightly.json";
/** Holds the pointer's last content while `nightly.json` is replaced. */
export const previousPointerName = "nightly-previous.json";

const repository = "repos/{owner}/{repo}";

/** Calls the GitHub API at `path` below this repository. */
export function callApi(run: Runner | undefined, path: string, ...args: string[]) {
  return runCommand("gh", ["api", ...args, `${repository}/${path}`], 60000, run);
}

/** The nightly version a tag stands for, or undefined for every other tag. */
export function taggedNightly(tag: string) {
  const version = tag.startsWith("v") ? tag.slice(1) : "";
  return parseNightly(version) && version;
}

/** The version that the text of a `nightly.json` names, or undefined when it names no nightly. */
export function pointedVersion(text: string) {
  try {
    const value: unknown = JSON.parse(text);
    if (value && typeof value === "object" && "version" in value) {
      const { version } = value;
      if (typeof version === "string" && parseNightly(version)) return version;
    }
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
  }
  return;
}

interface FeedAsset {
  id: number;
  name: string;
}

export function feedAssets(run?: Runner) {
  const text = callApi(run, `releases/tags/${feedTag}`, "--jq", "[.assets[] | {id, name, state}]");
  const assets = JSON.parse(text) as (FeedAsset & { state: string })[];
  return {
    all: assets,
    named: (name: string) =>
      assets.find((asset) => asset.name === name && asset.state === "uploaded"),
  };
}

export function hasFeed(history: readonly ListedRelease[]) {
  return history.some((release) => release.tagName === feedTag && !release.isDraft);
}

function readPointer(history: readonly ListedRelease[], run?: Runner) {
  if (!hasFeed(history)) return;
  const assets = feedAssets(run);
  const asset = assets.named(pointerName) ?? assets.named(previousPointerName);
  if (!asset) return;
  return pointedVersion(
    callApi(run, `releases/assets/${asset.id}`, "--header", "Accept: application/octet-stream"),
  );
}

export interface Nightlies {
  history: ListedRelease[];
  /** The tags of all published releases, stable ones too. */
  tags: string[];
  /** The versions of the published nightlies, the oldest first. */
  published: string[];
  /** The version that `nightly.json` names. */
  pointer: string | undefined;
}

/** The tags no new nightly may have: a version that `nightly.json` named stays used once deleted. */
export function usedTags({ tags, pointer }: Pick<Nightlies, "tags" | "pointer">) {
  return pointer === undefined ? tags : [...tags, "v" + pointer];
}

export function readNightlies(run?: Runner): Nightlies {
  const history = releaseHistory(run);
  const tags = history.filter((release) => !release.isDraft).map((release) => release.tagName);
  const published = tags
    .map(taggedNightly)
    .filter((version) => version !== undefined)
    .sort(compareNightlies);
  return { history, tags, published, pointer: readPointer(history, run) };
}
