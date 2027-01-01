import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Licence, LicencePlace } from "../../apps/web/src/licences/list.ts";
import { licenceText, tidy } from "./entries.ts";

interface PackageNotice {
  /** The version the text was taken for. A new version needs a new look at its licence. */
  version?: string;
  /** The file in `texts`, for a package that ships no licence file. */
  text?: string;
  inside?: readonly string[];
  /** For a package whose own licence field names none. */
  licence?: string;
  terms?: string;
}

const packageNotices: Readonly<Record<string, PackageNotice>> = {
  "@anthropic-ai/claude-agent-sdk": {
    licence: "Anthropic, all rights reserved",
    terms: "https://code.claude.com/docs/en/legal-and-compliance",
  },
  "@lobehub/icons-static-svg": { version: "1.107.0", text: "lobehub-icons.txt" },
  "@xterm/addon-serialize": { version: "0.14.0", text: "xterm.txt" },
  "@xterm/headless": { version: "6.0.0", text: "xterm.txt" },
  "pdfjs-dist": {
    inside: [
      "cmaps/LICENSE",
      "wasm/LICENSE_JBIG2",
      "wasm/LICENSE_PDFJS_JBIG2",
      "wasm/LICENSE_OPENJPEG",
      "wasm/LICENSE_PDFJS_OPENJPEG",
    ],
  },
  "onnxruntime-common": { version: "1.31.1", text: "onnx-runtime.txt" },
  "onnxruntime-node": { version: "1.31.1", text: "onnx-runtime.txt" },
  ssh2: { licence: "MIT" },
};

const noticeFile = /^(?:licen[cs]e|copying|notice|third.?party)/i;

/** The folders of the npm packages that hold the files, given with `/` between folders. */
export function packageFolders(files: Iterable<string>): string[] {
  const folders = new Set<string>();
  for (const file of files) {
    const folder = /^(.*\/node_modules\/(?:@[^/]+\/)?[^/]+)\//.exec(file)?.[1];
    if (folder !== undefined) folders.add(folder);
  }
  return [...folders];
}

/** The web address of a `repository` field, which may be short for one on GitHub. */
export function repositoryAddress(
  repository: string | { url?: string } | undefined,
): string | undefined {
  const url = typeof repository === "string" ? repository : repository?.url;
  if (url === undefined) return undefined;
  if (/^[\w.-]+\/[\w.-]+$/.test(url)) return `https://github.com/${url}`;
  const address = url
    .replace(/^git\+/, "")
    .replace(/^(?:git|ssh):\/\/(?:git@)?/, "https://")
    .replace(/\.git$/, "");
  return address.startsWith("https://") ? address : undefined;
}

function ownTexts(folder: string): string {
  return readdirSync(folder, { withFileTypes: true })
    .filter((file) => file.isFile() && noticeFile.test(file.name))
    .map((file) => file.name)
    .sort()
    .map((name) => tidy(readFileSync(join(folder, name), "utf8")))
    .join("\n\n");
}

/** The entry of the npm package in the folder, from its own files or else from its notice. */
export function packageEntry(
  folder: string,
  places: readonly LicencePlace[],
  notices: Readonly<Record<string, PackageNotice>> = packageNotices,
): Licence {
  const { name, version, license, repository } = JSON.parse(
    readFileSync(join(folder, "package.json"), "utf8"),
  ) as {
    name: string;
    version: string;
    license?: string;
    repository?: string | { url?: string };
  };
  const notice = notices[name] ?? {};
  let text = ownTexts(folder);
  if (notice.text !== undefined) {
    if (text) throw new Error(`${name} has a licence file now, so its notice is not needed`);
    if (notice.version !== version)
      throw new Error(`The licence text of ${name} is for ${notice.version}, not ${version}`);
    text = licenceText(notice.text);
  }
  for (const file of notice.inside ?? [])
    text += "\n\n" + tidy(readFileSync(join(folder, file), "utf8"));
  if (notice.terms !== undefined && !text.includes(notice.terms))
    throw new Error(`The licence of ${name} does not name ${notice.terms}`);
  const source = repositoryAddress(repository);
  return {
    name,
    version,
    licence: notice.licence ?? license ?? "",
    places,
    ...(source !== undefined && { source }),
    ...(notice.terms !== undefined && { terms: notice.terms }),
    text,
  };
}

/** Throws when a package notice stands for nothing in the list. */
export function checkNoticesUsed(
  entries: readonly Licence[],
  notices: Readonly<Record<string, PackageNotice>> = packageNotices,
): void {
  const unused = Object.keys(notices).filter(
    (name) => !entries.some((entry) => entry.name === name),
  );
  if (unused.length > 0)
    throw new Error(`These licence notices match nothing that ships: ${unused.join(", ")}`);
}
