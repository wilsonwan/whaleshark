import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  callApi,
  feedAssets,
  feedTag,
  hasFeed,
  pointerName,
  previousPointerName,
  type Nightlies,
} from "./nightly-releases.ts";
import { runCommand, type Runner } from "./release-command.ts";
import { compareNightlies } from "./release-manifest.ts";

const nextPointerName = "nightly-next.json";
const notes =
  "Nightly builds of Whaleshark read `nightly.json` here to find the newest nightly. There is nothing to install in this release.";

function createFeed(folder: string, text: string, commit: string, run?: Runner) {
  const path = join(folder, pointerName);
  writeFileSync(path, text);
  const kind = ["--prerelease", "--latest=false", "--target", commit];
  const words = ["--title", "Nightly feed", "--notes", notes];
  runCommand("gh", ["release", "create", feedTag, ...kind, ...words, path], 120000, run);
}

function renameAsset(id: number, name: string, run?: Runner) {
  callApi(run, `releases/assets/${id}`, "--method", "PATCH", "--raw-field", `name=${name}`);
}

/** Puts back the pointer that an interrupted replacement had set aside, and returns the feed. */
function restorePointer(run?: Runner) {
  const assets = feedAssets(run);
  const previous = assets.named(previousPointerName);
  if (assets.named(pointerName) || !previous) return assets;
  renameAsset(previous.id, pointerName, run);
  return feedAssets(run);
}

function replacePointer(folder: string, text: string, run?: Runner) {
  const remove = (id: number) => callApi(run, `releases/assets/${id}`, "--method", "DELETE");
  const assets = restorePointer(run);
  const current = assets.named(pointerName);
  for (const { id } of assets.all) if (id !== current?.id) remove(id);

  const path = join(folder, nextPointerName);
  writeFileSync(path, text);
  runCommand("gh", ["release", "upload", feedTag, path], 120000, run);
  const next = feedAssets(run).named(nextPointerName);
  if (!next) throw new Error("The new pointer was not uploaded.");
  try {
    if (current) renameAsset(current.id, previousPointerName, run);
    renameAsset(next.id, pointerName, run);
  } catch (error) {
    restorePointer(run);
    throw error;
  }
  if (current) remove(current.id);
}

/**
 * Makes `nightly.json` name `version`, and creates its release at `commit` when it is missing.
 * Throws when it already names a newer version. A failure leaves it naming what it did, unless
 * GitHub also refuses to put the old file back.
 */
export function movePointer(
  version: string,
  commit: string,
  { history, pointer }: Pick<Nightlies, "history" | "pointer">,
  run?: Runner,
) {
  if (pointer !== undefined && compareNightlies(version, pointer) < 0)
    throw new Error(`${pointerName} already names ${pointer}, which is newer than ${version}.`);
  const folder = mkdtempSync(join(tmpdir(), "nightly-feed-"));
  try {
    const text = JSON.stringify({ version }) + "\n";
    if (hasFeed(history)) replacePointer(folder, text, run);
    else createFeed(folder, text, commit, run);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}
