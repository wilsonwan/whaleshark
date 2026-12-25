import { posix } from "node:path";
import { maxIconBytes } from "@whaleshark/protocol";
import { Abandoned, type FileCall } from "./files-call.ts";
import { readBytes, withFile } from "./files-read.ts";
import { iconImage, type IconImage } from "./project-icon-image.ts";

/** Most names read from one folder, and from all folders of one search. */
export const maxFolderNames = 2_000;
export const maxSearchNames = 20_000;
/** Most paths one search tries to open as an image, and most images it compares. */
const maxTriedPaths = 256;
const maxRankedImages = 48;
const maxWorkspaceApps = 12;
const maxDeclared = 16;
const headBytes = 64 * 1024;
const maxSide = 4096;
const usefulSide = 64;
const idealSide = 128;

const appFolders = ["web", "www", "site", "website", "frontend", "client", "app", "ui", "desktop"];
const workspaceFolders = ["apps", "packages"];
const imageFolders = [
  "",
  "public",
  "static",
  "app",
  "src/app",
  "assets",
  "src/assets",
  "src",
  "icons",
  "images",
  "public/icons",
  "public/images",
  "public/assets",
  "static/icons",
  "static/images",
  "static/img",
  "assets/icons",
  "assets/images",
  "src/assets/images",
  "app/assets/images",
  "resources",
  "src-tauri/icons",
  "app/src/main/res/mipmap-xxxhdpi",
];
const declaringFolders = ["", "public", "static", "src"];
const servedFolders = ["public", "static", "", "src"];

const skippedFolders = new Set([
  "node_modules",
  "bower_components",
  "vendor",
  "third_party",
  "pods",
  "venv",
  "site-packages",
  "dist",
  "build",
  "out",
  "output",
  "target",
  "coverage",
  "tmp",
]);

const size = String.raw`(?:[-_.]?\d{1,4}(?:x\d{1,4})?)?(?:@\dx)?`;
const extension = String.raw`\.(?:svg|png|webp|ico|jpe?g)$`;
const names = [
  new RegExp(
    `^(?:app[-_]?icon|icon|apple[-_]touch[-_]icon(?:${size}-precomposed)?|apple[-_]icon|android[-_]chrome|web-app-manifest|ic_launcher)${size}${extension}`,
    "i",
  ),
  new RegExp(`^fav[-_]?icon${size}${extension}`, "i"),
  new RegExp(`^(?:logo(?:[-_]?(?:mark|icon|square))?|brand[-_]?icon)${size}${extension}`, "i"),
];
const manifestNames = ["site.webmanifest", "manifest.webmanifest", "manifest.json"];

export interface FoundIcon {
  path: string;
  type: IconImage["type"];
}

interface Candidate {
  path: string;
  base: number;
  name: number;
}

/**
 * The project's icons, the best first. It opens only a fixed set of folders and reads a bounded
 * number of names, whatever the project's size, and a path that cannot be read is passed over.
 */
export async function findIcons(call: FileCall): Promise<FoundIcon[]> {
  const search = new IconSearch(call);
  const candidates = new Map<string, Candidate>();
  const bases = await search.bases();
  for (const [base, folder] of bases.entries()) {
    const declared = await search.declared(folder);
    const named = await search.named(folder);
    for (const candidate of [...declared, ...named]) {
      if (!candidates.has(candidate.path)) candidates.set(candidate.path, { ...candidate, base });
    }
  }
  const ranked: { found: FoundIcon; rank: (number | string)[] }[] = [];
  const tried = [...candidates.values()]
    .sort((a, b) => a.base - b.base || a.name - b.name)
    .slice(0, maxTriedPaths);
  for (const candidate of tried) {
    if (ranked.length >= maxRankedImages) break;
    const image = await search.image(candidate.path);
    const shape = image && shapeRank(image);
    if (!image || shape === undefined) continue;
    const { path, base, name } = candidate;
    ranked.push({
      found: { path, type: image.type },
      rank: [shape === wide ? 1 : 0, base, shape, name, sizeRank(image), path],
    });
  }
  return ranked.sort((a, b) => compare(a.rank, b.rank)).map(({ found }) => found);
}

function compare(a: readonly (number | string)[], b: readonly (number | string)[]): number {
  for (const [index, value] of a.entries()) {
    const other = b[index]!;
    if (value !== other) return value < other ? -1 : 1;
  }
  return 0;
}

const wide = 2;

/** 0 for a square that is large enough, 1 for a small or unknown one, 2 for any other shape. */
function shapeRank({ type, size }: IconImage): number | undefined {
  if (!size) return 1;
  const longer = Math.max(size.width, size.height);
  const shorter = Math.min(size.width, size.height);
  const scales = type === "image/svg+xml";
  if (shorter <= 0 || longer / shorter > 2 || (!scales && longer > maxSide)) return undefined;
  if (longer / shorter > 1.1) return wide;
  return scales || shorter >= usefulSide ? 0 : 1;
}

/** Prefers what scales, then the smallest that is still sharp, then the largest below that. */
function sizeRank({ type, size }: IconImage): number {
  if (type === "image/svg+xml") return 0;
  const side = size ? Math.min(size.width, size.height) : 0;
  return side >= idealSide ? side : 2 * maxSide - side;
}

function allowed(path: string): boolean {
  return path
    .split("/")
    .every((part) => !part.startsWith(".") && !skippedFolders.has(part.toLowerCase()));
}

class IconSearch {
  readonly #call: FileCall;
  #left = maxSearchNames;

  constructor(call: FileCall) {
    this.#call = call;
  }

  async bases(): Promise<string[]> {
    const top = new Set(await this.#names(""));
    const apps: string[] = [];
    for (const folder of workspaceFolders) {
      if (!top.has(folder)) continue;
      const children = (await this.#names(folder)).filter(allowed);
      const order = (name: string) => {
        const at = appFolders.indexOf(name.toLowerCase());
        return at === -1 ? appFolders.length : at;
      };
      children.sort((a, b) => order(a) - order(b) || (a < b ? -1 : 1));
      apps.push(...children.slice(0, maxWorkspaceApps).map((name) => posix.join(folder, name)));
    }
    return ["", ...appFolders.filter((name) => top.has(name)), ...apps];
  }

  /** What the index page and the web manifests of an app point to. */
  async declared(base: string): Promise<Omit<Candidate, "base">[]> {
    const found: Omit<Candidate, "base">[] = [];
    for (const folder of declaringFolders) {
      const from = posix.join(base, folder);
      const html = await this.#text(posix.join(from, "index.html"));
      const links = html === undefined ? [] : pageIcons(html);
      const manifests = links.filter((link) => link.manifest).map((link) => link.href);
      const addresses = links.filter((link) => !link.manifest).map((link) => link.href);
      for (const address of addresses) found.push(...this.#served(base, from, address));
      const paths = [
        ...manifests.flatMap((address) => this.#served(base, from, address)),
        ...manifestNames.map((name) => ({ path: posix.join(from, name) })),
      ];
      for (const path of new Set(paths.map((entry) => entry.path))) {
        const text = await this.#text(path);
        if (text === undefined) continue;
        for (const address of manifestIcons(text))
          found.push(...this.#served(base, posix.dirname(path), address));
      }
    }
    return found.slice(0, maxDeclared * servedFolders.length);
  }

  async named(base: string): Promise<Omit<Candidate, "base">[]> {
    const found: Omit<Candidate, "base">[] = [];
    for (const folder of imageFolders) {
      const path = posix.join(base, folder);
      for (const entry of await this.#names(path)) {
        const name = names.findIndex((pattern) => pattern.test(entry));
        if (name !== -1) found.push({ path: posix.join(path, entry), name });
      }
    }
    return found;
  }

  image(path: string): Promise<IconImage | undefined> {
    return this.#quiet(() =>
      withFile(this.#call, path, async (file, stat, opened) => {
        if (!allowed(opened.toString()) || stat.size > BigInt(maxIconBytes)) return undefined;
        return iconImage(
          await readBytes(this.#call, file, 0, Math.min(headBytes, Number(stat.size))),
        );
      }),
    );
  }

  #served(base: string, from: string, address: string): Omit<Candidate, "base">[] {
    const path = localPath(address);
    if (path === undefined) return [];
    const folders = servedFolders.map((folder) => posix.join(base, folder));
    const starts = path.startsWith("/") ? folders : [from, ...folders];
    return [...new Set(starts.map((start) => posix.join(start, path.replace(/^\/+/, ""))))]
      .filter((found) => !found.startsWith("../") && allowed(found))
      .map((found) => ({ path: found, name: 0 }));
  }

  #text(path: string): Promise<string | undefined> {
    return this.#quiet(() =>
      withFile(this.#call, path, async (file, stat, opened) => {
        if (!allowed(opened.toString())) return undefined;
        const wanted = Math.min(headBytes, Number(stat.size));
        return (await readBytes(this.#call, file, 0, wanted)).toString("utf8");
      }),
    );
  }

  async #names(path: string): Promise<string[]> {
    const found = await this.#quiet(async () => {
      const real = await this.#call.resolve(
        path === "" || path === "." ? undefined : path,
        "folder",
      );
      const folder = await this.#call.fs((system) => system.openFolder(real));
      try {
        if (!allowed((await this.#call.checkOpened(folder)).toString())) return [];
        const entries: string[] = [];
        for await (const { name } of folder.entries()) {
          if (this.#call.abandoned) throw new Abandoned("The call timed out");
          if (this.#left <= 0 || entries.length >= maxFolderNames) break;
          this.#left--;
          entries.push(name.toString());
        }
        return entries.sort();
      } finally {
        await folder.close().catch(() => {});
      }
    });
    return found ?? [];
  }

  async #quiet<T>(read: () => Promise<T>): Promise<T | undefined> {
    try {
      return await read();
    } catch (error) {
      if (error instanceof Abandoned) throw error;
      return undefined;
    }
  }
}

function localPath(address: string): string | undefined {
  const bare = address
    .trim()
    .replace(/^%[A-Z_]+%/, "")
    .replace(/[?#].*$/, "");
  if (bare === "" || bare.startsWith("//") || /^[a-z][a-z0-9+.-]*:/i.test(bare)) return undefined;
  try {
    const path = decodeURIComponent(bare);
    return /\p{Cc}/u.test(path) ? undefined : path;
  } catch {
    return undefined;
  }
}

export function pageIcons(html: string): { href: string; manifest: boolean }[] {
  const found: { href: string; manifest: boolean }[] = [];
  for (const [tag] of html.matchAll(/<link\s[^>]{1,2000}>/gi)) {
    const attribute = (name: string) => {
      const match = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, "i").exec(
        tag,
      );
      return match?.[1] ?? match?.[2] ?? match?.[3];
    };
    const rel = attribute("rel")?.toLowerCase().split(/\s+/) ?? [];
    const href = attribute("href");
    const manifest = rel.includes("manifest");
    if (href && (manifest || rel.includes("icon") || rel.includes("apple-touch-icon")))
      found.push({ href, manifest });
    if (found.length >= maxDeclared) break;
  }
  return found;
}

function manifestIcons(text: string): string[] {
  let manifest: unknown;
  try {
    manifest = JSON.parse(text);
  } catch {
    return [];
  }
  if (typeof manifest !== "object" || manifest === null || !("icons" in manifest)) return [];
  const { icons } = manifest;
  if (!Array.isArray(icons)) return [];
  return icons.slice(0, maxDeclared).flatMap((icon: unknown) => {
    if (typeof icon !== "object" || icon === null || !("src" in icon)) return [];
    if ("purpose" in icon && icon.purpose === "monochrome") return [];
    return typeof icon.src === "string" ? [icon.src] : [];
  });
}
