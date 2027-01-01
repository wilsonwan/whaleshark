import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import type { Licence } from "../../apps/web/src/licences/list.ts";
import type { BundleArch, BundleSystem } from "../../apps/server/src/bundle/manifest.ts";
import { videoProgram } from "../../apps/server/src/devices/video-program.ts";
import { keptPackages } from "../../apps/server/src/bundle/native.ts";
import nodeRuntime from "../../apps/server/node-runtime.json" with { type: "json" };
import { downloadEntries } from "./downloads.ts";
import { finishEntries, licenceText, tidy } from "./entries.ts";
import { packageEntry, packageFolders } from "./npm.ts";
import { findPackage, installedPackage } from "../installed-package.ts";

const places = ["Server"] as const;

/** What the speech engine's package says is built into its libraries, by the file that says so. */
const engineParts: Readonly<Record<string, Omit<Licence, "places" | "text"> & { file: string }>> = {
  "LICENSE.ggml": {
    name: "ggml",
    licence: "MIT",
    source: "https://github.com/ggml-org/ggml",
    file: "ggml.txt",
  },
  "LICENSE.miniz": {
    name: "miniz",
    licence: "MIT",
    source: "https://github.com/richgel999/miniz",
    file: "miniz.txt",
  },
  "LICENSE.silero_vad": {
    name: "Silero VAD",
    licence: "MIT",
    source: "https://github.com/snakers4/silero-vad",
    file: "silero-vad.txt",
  },
};

/** Throws when the notices in the engine package's `licenses` folder are not the ones listed. */
export function checkEngineParts(licences: string, engineLicence: string): void {
  const names = readdirSync(licences).sort();
  if (names.join() !== ["LICENSE", ...Object.keys(engineParts)].sort().join())
    throw new Error(`The speech engine carries other licences than the list: ${names.join(", ")}`);
  for (const name of names) {
    const part = engineParts[name];
    const listed = part ? licenceText(part.file) : engineLicence;
    if (tidy(readFileSync(join(licences, name), "utf8")) !== listed)
      throw new Error(`The speech engine's ${name} is not the text in the list`);
  }
}

function keptEntries(
  serverDir: string,
  arches: readonly BundleArch[],
  system: BundleSystem,
): Licence[] {
  const entries = new Map<string, Licence>();
  const folders = new Map<string, string>();
  const covered = new Map<string, Set<string>>();
  for (const arch of arches)
    for (const { name, dependent } of keptPackages(arch, system)) {
      const from = dependent === undefined ? serverDir : folders.get(dependent)!;
      if (dependent !== undefined && name.includes(`${system}-${arch}`)) {
        covered.set(dependent, (covered.get(dependent) ?? new Set([dependent])).add(name));
        const installed = installedPackage(from, name);
        if (installed !== undefined && existsSync(join(installed, "licenses")))
          checkEngineParts(join(installed, "licenses"), entries.get(dependent)!.text);
        continue;
      }
      const folder = findPackage(from, name);
      folders.set(name, folder);
      entries.set(name, packageEntry(folder, places));
    }
  return [...entries.values()].map((entry) => {
    const covers = covered.get(entry.name);
    return covers ? { ...entry, covers: [...covers] } : entry;
  });
}

export const nodeEntry = (version: string = nodeRuntime.version): Licence => ({
  name: "Node.js",
  version,
  licence: "MIT",
  places,
  source: "https://github.com/nodejs/node",
  note: "The licence covers Node.js and the libraries built into it.",
  text: licenceText("node.txt"),
});

export const libraryEntry = (): Licence => ({
  name: "libatomic",
  version: nodeRuntime.library.version,
  licence: "GPL-3.0-or-later WITH GCC-exception-3.1",
  places,
  source: `https://snapshot.debian.org/package/gcc-12/${encodeURIComponent(nodeRuntime.library.version)}/`,
  note: "Node.js uses this library of GCC. It is the file libatomic.so.1, unchanged from Debian's package libatomic1. Its source code is at the address above.",
  text: licenceText("libatomic.txt"),
});

export const videoProgramEntry = (): Licence => ({
  name: "scrcpy server",
  version: videoProgram.version,
  licence: "Apache-2.0",
  places,
  source: "https://github.com/Genymobile/scrcpy",
  note: "The program that sends the screen of an Android device. It is the file scrcpy-server, unchanged from the release of scrcpy.",
  text: licenceText("scrcpy.txt"),
});

const wordsModule = "/apps/server/src/dictation/common-words.ts";
const wordsText = `Dictation corrects words with the first 5,000 alphabetic entries of top_english_words_lower_10000.txt, by david47k:
https://github.com/david47k/top-english-wordlists

The list comes from Google Books Ngrams, years 1950 to 2012. It is licensed under the Creative Commons Attribution 3.0 Unported licence.`;

/** The entries of everything the server's bundles for the CPUs hold or download. */
export function serverEntries(
  checkout: string,
  files: readonly string[],
  arches: readonly BundleArch[],
  system: BundleSystem = "linux",
): Licence[] {
  if (!files.some((file) => file.endsWith(wordsModule)))
    throw new Error("The server has no common words, so their licence entry matches nothing");
  const serverDir = join(realpathSync(checkout), "apps", "server");
  const terminal = findPackage(serverDir, "node-pty");
  return finishEntries([
    ...packageFolders(files).map((folder) => packageEntry(folder, places)),
    ...keptEntries(serverDir, arches, system),
    ...Object.values(engineParts).map(({ file, ...part }) => ({
      ...part,
      places,
      note: "Built into the speech engine, transcribe-cpp.",
      text: licenceText(file),
    })),
    {
      ...packageEntry(findPackage(terminal, "node-addon-api"), places),
      note: "Built into the Node add-ons of node-pty and onnxruntime-node.",
    },
    nodeEntry(),
    ...(system === "linux" ? [libraryEntry()] : []),
    videoProgramEntry(),
    {
      name: "Top English word lists",
      licence: "CC-BY-3.0",
      places,
      source: "https://github.com/david47k/top-english-wordlists",
      terms: "https://creativecommons.org/licenses/by/3.0/",
      text: `${wordsText}\n\n${licenceText("cc-by-3.0.txt")}`,
    },
    ...downloadEntries(),
  ]);
}

const rule = "=".repeat(80);

/** The text of the bundle's notices file. Node's licence is in a file of its own beside it. */
export function noticesText(own: string, entries: readonly Licence[]): string {
  const parts = entries.map((entry) => {
    const { name, version, licence, downloaded, source, terms, covers, note, text } = entry;
    return [
      [name, version].filter(Boolean).join(" "),
      `Licence: ${licence}`,
      ...(source ? [`Source: ${source}`] : []),
      ...(terms ? [`Terms: ${terms}`] : []),
      ...(covers ? [`Covers: ${covers.join(", ")}`] : []),
      ...(downloaded ? ["Downloaded on request, and not in this folder."] : []),
      ...(note ? [note] : []),
      "",
      name === nodeEntry().name ? "The licence is in the file NODE-LICENSE." : text,
    ].join("\n");
  });
  return [`Whaleshark server\n\n${tidy(own)}`, ...parts].join(`\n\n${rule}\n\n`) + "\n";
}

export const ownLicence = (checkout: string) =>
  tidy(readFileSync(join(checkout, "LICENSE"), "utf8"));
