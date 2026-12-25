import { mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { movePointer } from "./nightly-feed.ts";
import { nightlyNotes } from "./nightly-notes.ts";
import {
  callApi,
  feedTag,
  readNightlies,
  taggedNightly,
  type Nightlies,
} from "./nightly-releases.ts";
import { runCommand, type Runner } from "./release-command.ts";
import { checkFiles } from "./release-files.ts";
import { compareNightlies, releaseKind } from "./release-manifest.ts";

export const keptNightlies = 30;

interface Draft {
  isDraft: boolean;
  isPrerelease: boolean;
  targetCommitish: string;
  assets: { name: string; size: number; state: string }[];
}

function removeDraft(tag: string, run?: Runner) {
  const view = ["release", "view", tag, "--json", "databaseId,isDraft"];
  const release = JSON.parse(runCommand("gh", view, 60000, run)) as {
    databaseId: number;
    isDraft: boolean;
  };
  if (release.isDraft) callApi(run, `releases/${release.databaseId}`, "--method", "DELETE");
}

function removeOrphanTags(published: readonly string[], run?: Runner) {
  const refs = callApi(run, "git/matching-refs/tags/v", "--paginate", "--jq", ".[].ref");
  for (const ref of refs.split("\n")) {
    const tag = ref.replace(/^refs\/tags\//, "");
    const version = taggedNightly(tag);
    if (version && !published.includes(version))
      callApi(run, `git/refs/tags/${tag}`, "--method", "DELETE");
  }
}

function deleteNightly(version: string, run?: Runner) {
  const tag = "v" + version;
  runCommand("gh", ["release", "delete", tag, "--yes", "--cleanup-tag"], 60000, run);
}

/**
 * Removes what a failed run left behind: drafts, a published nightly that the pointer never
 * reached, and nightly tags without a release. Returns the nightlies that stay.
 */
function removeLeftovers({ history, published, pointer }: Nightlies, run?: Runner) {
  for (const { tagName, isDraft } of history)
    if (isDraft && (taggedNightly(tagName) || tagName === feedTag)) removeDraft(tagName, run);
  const reached = published.filter(
    (version) => pointer === undefined || compareNightlies(version, pointer) <= 0,
  );
  for (const version of published) if (!reached.includes(version)) deleteNightly(version, run);
  removeOrphanTags(reached, run);
  return reached;
}

function checkDraft(tag: string, commit: string, paths: readonly string[], run?: Runner) {
  const fields = "isDraft,isPrerelease,targetCommitish,assets";
  const draft = JSON.parse(
    runCommand("gh", ["release", "view", tag, "--json", fields], 60000, run),
  ) as Draft;
  const attached = draft.assets.map(({ name, size, state }) => `${name} ${size} ${state}`);
  const expected = paths.map((path) => `${basename(path)} ${statSync(path).size} uploaded`);
  if (
    !draft.isDraft ||
    !draft.isPrerelease ||
    draft.targetCommitish !== commit ||
    attached.sort().join("\n") !== expected.sort().join("\n")
  )
    throw new Error("The draft does not hold exactly the release's eleven files.");
}

function createDraft(
  tag: string,
  commit: string,
  notes: string,
  paths: readonly string[],
  run?: Runner,
) {
  const folder = mkdtempSync(join(tmpdir(), "nightly-"));
  try {
    const file = join(folder, "notes.md");
    writeFileSync(file, notes);
    const kind = ["--draft", "--prerelease", "--target", commit];
    const words = ["--title", `Whaleshark ${tag.slice(1)}`, "--notes-file", file];
    runCommand("gh", ["release", "create", tag, ...kind, ...words, ...paths], 900000, run);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

function withdraw(version: string, run?: Runner) {
  const tag = "v" + version;
  const { history, published } = readNightlies(run);
  if (history.some((release) => release.tagName === tag))
    runCommand("gh", ["release", "delete", tag, "--yes"], 60000, run);
  removeOrphanTags(
    published.filter((other) => other !== version),
    run,
  );
}

function prune(published: readonly string[], log: (line: string) => void, run?: Runner) {
  for (const version of published.slice(0, -keptNightlies))
    try {
      deleteNightly(version, run);
      log(`Deleted the old nightly ${version}.`);
    } catch (error) {
      log(
        `::warning::Could not delete the old nightly ${version}, so the next nightly tries again. ${(error as Error).message}`,
      );
    }
}

/**
 * GitHub answers 404 or 403 when a workflow's token creates or publishes a release at a commit that
 * changes `.github/workflows` relative to the default branch: https://docs.github.com/en/rest/releases/releases#create-a-release
 */
function whyRefused(message: string, commit: string, run?: Runner) {
  if (!/HTTP 40[34]\b/.test(message)) return "";
  const workflows = (ref: string) =>
    callApi(run, `contents/.github${ref}`, "--jq", '.[] | select(.name == "workflows") | .sha');
  try {
    if (workflows(`?ref=${commit}`) === workflows("")) return "";
  } catch (error) {
    return ` Its workflow files could not be compared with the default branch: ${(error as Error).message}`;
  }
  return " The files in .github/workflows differ between the commit of this nightly and the default branch, and GitHub then does not let a workflow publish a release. They probably changed while the nightly was built. The next nightly contains the change.";
}

/**
 * Publishes the signed nightly in `folder`, built at `commit`, then points `nightly.json` at it
 * and deletes the oldest nightlies. When it throws, neither the release nor the pointer changed;
 * should GitHub also refuse the clean-up, the next call does it.
 */
export function publishNightly(
  folder: string,
  version: string,
  commit: string,
  log: (line: string) => void,
  run?: Runner,
) {
  if (releaseKind(version) !== "nightly") throw new Error("Only a nightly is published this way.");
  if (!/^[0-9a-f]{40}$/.test(commit)) throw new Error("Expected the commit of the nightly.");
  const { paths } = checkFiles(resolve(folder), version, "signed");
  const before = readNightlies(run);
  for (const known of [...before.published, before.pointer])
    if (known !== undefined && compareNightlies(version, known) <= 0)
      throw new Error(`${version} is not newer than ${known}, which was already published.`);
  const kept = removeLeftovers(before, run);
  const notes = nightlyNotes(version, kept.at(-1), commit, run);
  const tag = "v" + version;
  try {
    createDraft(tag, commit, notes, paths, run);
    checkDraft(tag, commit, paths, run);
    const publish = ["--draft=false", "--prerelease", "--latest=false"];
    runCommand("gh", ["release", "edit", tag, ...publish], 60000, run);
    try {
      movePointer(version, commit, before, run);
    } catch (error) {
      if (readNightlies(run).pointer !== version) throw error;
    }
  } catch (error) {
    const { message } = error as Error;
    const why = whyRefused(message, commit, run);
    try {
      withdraw(version, run);
    } catch (left) {
      log(
        `::warning::Could not remove what is left of ${version}, so the next nightly tries again. ${(left as Error).message}`,
      );
    }
    throw new Error(`Could not publish ${version}: ${message}${why}`, { cause: error });
  }
  log(`Published Whaleshark ${version}.`);
  prune([...kept, version], log, run);
}
