import { access, readdir } from "node:fs/promises";
import { join } from "node:path";
import { versionOf } from "./android-avds.ts";

/** A system for emulators that is in an Android SDK. */
export interface SystemImage {
  version: string;
  level: number;
  tag: string;
  abi: string;
  /** From the folder of the SDK, or the whole path of one that is in the SDK of this server. */
  path: string;
}

/** Those for phones and tablets, the best first. Others are for watches, cars or televisions. */
const tags = ["google_apis", "google_apis_playstore", "default"];
const level = /^android-(\d+)(?:\.\d+)?$/;

const abiOf = (arch: string) => (arch === "arm64" ? "arm64-v8a" : "x86_64");

async function imagesIn(sdk: string, arch: string): Promise<SystemImage[]> {
  const abi = abiOf(arch);
  const folders = await readdir(join(sdk, "system-images")).catch(() => []);
  const newestFirst = folders
    .map((folder) => ({ folder, level: Number(level.exec(folder)?.[1] ?? 0) }))
    .sort((a, b) => b.level - a.level || (a.folder < b.folder ? 1 : -1));
  const found = await Promise.all(
    newestFirst.flatMap((each) =>
      tags.map(async (tag): Promise<SystemImage[]> => {
        const version = versionOf(each.level);
        const path = join("system-images", each.folder, tag, abi);
        const isWhole = await access(join(sdk, path, "system.img")).then(
          () => true,
          () => false,
        );
        return version && isWhole ? [{ version, level: each.level, tag, abi, path }] : [];
      }),
    ),
  );
  return found.flat();
}

/** One for each version of Android, the newest first, and that of the person's SDK if both have it. */
export async function readImages(
  sdk: string | undefined,
  ownSdk?: string,
  arch: string = process.arch,
): Promise<SystemImage[]> {
  const images = sdk && sdk !== ownSdk ? await imagesIn(sdk, arch) : [];
  if (ownSdk)
    for (const image of await imagesIn(ownSdk, arch))
      images.push({ ...image, path: join(ownSdk, image.path) });
  const versions = new Map<string, SystemImage>();
  for (const image of images) if (!versions.has(image.version)) versions.set(image.version, image);
  return [...versions.values()].sort((a, b) => b.level - a.level);
}
