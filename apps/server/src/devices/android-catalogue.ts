import { httpsSource, type DownloadSource } from "../dictation/download-source.ts";
import type { Sha1File } from "../dictation/models.ts";
import { versionOf } from "./android-avds.ts";

const base = "https://dl.google.com/android/repository/";
const systems = `${base}sys-img/google_apis/`;
const lists = [
  { url: `${base}repository2-3.xml`, files: base },
  { url: `${systems}sys-img2-3.xml`, files: systems },
];
const maxListBytes = 8 * 1024 * 1024;
const listMs = 30_000;
/** The packages that are not previews. */
const stable = "channel-0";

export interface Host {
  platform: NodeJS.Platform;
  arch: string;
}

/** What Google calls the computers for which it has tools. */
const hosts: Partial<Record<string, { os: string; arch: string; abi: string }>> = {
  "linux x64": { os: "linux", arch: "x64", abi: "x86_64" },
  "darwin x64": { os: "macosx", arch: "x64", abi: "x86_64" },
  "darwin arm64": { os: "macosx", arch: "aarch64", abi: "arm64-v8a" },
};
const hostOf = ({ platform, arch }: Host) => hosts[`${platform} ${arch}`];

export const hasTools = (host: Host) => hostOf(host) !== undefined;

/** `adb` reaches devices, `emulator` runs emulators, and `system` is the Android on them. */
export type ToolPart = "adb" | "emulator" | "system";
const packages = { adb: "platform-tools", emulator: "emulator" };

export interface ToolPackage extends Sha1File {
  /** Where its files belong in the folder of an SDK. */
  folder: string;
  /** The name of the only folder in the archive. */
  root: string;
}

export interface Tools {
  packages: ToolPackage[];
  /** The licences of the packages, word for word, with an empty line between two. */
  terms: string;
}

interface Archive {
  os: string | undefined;
  arch: string | undefined;
  file: Sha1File;
}

interface Listed {
  path: string;
  licence: string;
  revision: number[];
  archives: Archive[];
}

export class NoCatalogue extends Error {}

const entities: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const plain = (text: string) =>
  text.replace(/&(?:#(\d+)|#x([\da-f]+)|(\w+));/gi, (whole, number, hex, name) => {
    if (name) return entities[name as string] ?? whole;
    const code = number ? Number(number) : Number.parseInt(hex as string, 16);
    return code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  });

function* elements(text: string, name: string): Generator<{ head: string; body: string }> {
  for (const [, head, body] of text.matchAll(
    new RegExp(`<${name}(\\s[^>]*)?>([\\s\\S]*?)</${name}>`, "g"),
  ))
    yield { head: head ?? "", body: body! };
}
function first(text: string, name: string): string | undefined {
  for (const { body } of elements(text, name)) return body.trim();
  return undefined;
}
const attribute = (head: string, name: string) =>
  new RegExp(`\\s${name}="([^"]*)"`).exec(head)?.[1];
const refOf = (text: string, name: string) =>
  attribute(new RegExp(`<${name}(\\s[^>]*?)/?>`).exec(text)?.[1] ?? "", "ref");

function readArchive(text: string, files: string): Archive[] {
  const whole = first(text, "complete") ?? "";
  const file = first(whole, "url") ?? "";
  const bytes = Number(first(whole, "size"));
  const sha1 = first(whole, "checksum") ?? "";
  if (!/^\w[\w.-]*\.zip$/.test(file) || !Number.isSafeInteger(bytes) || bytes <= 0) return [];
  if (!/^[\da-f]{40}$/.test(sha1)) return [];
  const os = first(text, "host-os");
  return [{ os, arch: first(text, "host-arch"), file: { file, bytes, sha1, url: files + file } }];
}

function readPackages(text: string, files: string): Listed[] {
  return [...elements(text, "remotePackage")].flatMap(({ head, body }) => {
    const path = attribute(head, "path");
    const licence = refOf(body, "uses-license");
    if (!path || !licence || refOf(body, "channelRef") !== stable) return [];
    const revision = first(body, "revision") ?? "";
    return {
      path,
      licence,
      revision: ["major", "minor", "micro"].map((part) => Number(first(revision, part) ?? 0)),
      archives: [...elements(body, "archive")].flatMap((archive) =>
        readArchive(archive.body, files),
      ),
    };
  });
}

function newestFirst(a: number[], b: number[]): number {
  const at = a.findIndex((number, index) => number !== b[index]);
  return at < 0 ? 0 : b[at]! - a[at]!;
}

/** The tools for Android that Google offers now, from its own lists for Android Studio. */
export class AndroidCatalogue {
  readonly #licences: ReadonlyMap<string, string>;
  readonly #packages: readonly Listed[];

  /** `texts` are Google's lists, each with the address that the names of its files belong to. */
  constructor(texts: readonly { text: string; files: string }[]) {
    this.#packages = texts.flatMap(({ text, files }) => readPackages(text, files));
    this.#licences = new Map(
      texts.flatMap(({ text }) =>
        [...elements(text, "license")].flatMap(({ head, body }): [string, string][] => {
          const id = attribute(head, "id");
          return id ? [[id, plain(body).trim()]] : [];
        }),
      ),
    );
  }

  /** The versions of Android for emulators on a computer, the newest first, with their bytes. */
  versions(host: Host): { version: string; download: number }[] {
    const abi = hostOf(host)?.abi;
    const versions = new Map<string, number>();
    if (abi)
      for (const { version, archives } of this.#systems(abi))
        if (archives[0] && !versions.has(version)) versions.set(version, archives[0].file.bytes);
    return [...versions].map(([version, download]) => ({ version, download }));
  }

  /**
   * The newest of each part for a computer, with `version` that of the Android on emulators. Throws
   * `NoCatalogue` when one is missing.
   */
  tools(parts: readonly ToolPart[], host: Host, version?: string): Tools {
    const own = hostOf(host);
    if (!own) throw new NoCatalogue("Google has no tools for this kind of computer");
    const chosen = parts.map((part) => {
      const { path, archives, licence } = this.#newest(part, own.abi, version);
      const archive = archives.find(
        ({ os, arch }) =>
          (os === undefined || os === own.os) && (arch === undefined || arch === own.arch),
      );
      const terms = this.#licences.get(licence);
      if (!archive || !terms) throw new NoCatalogue(`Google's lists lack ${path}`);
      const names = path.split(";");
      return { ...archive.file, folder: names.join("/"), root: names.at(-1)!, terms };
    });
    return {
      packages: chosen.map(({ terms: _, ...each }) => each),
      terms: [...new Set(chosen.map(({ terms }) => terms))].join("\n\n"),
    };
  }

  #newest(part: ToolPart, abi: string, version: string | undefined): Listed {
    const found =
      part === "system"
        ? this.#systems(abi).find((each) => version === undefined || each.version === version)
        : this.#packages
            .filter(({ path }) => path === packages[part])
            .sort((a, b) => newestFirst(a.revision, b.revision))[0];
    if (!found) throw new NoCatalogue(`Google's lists lack ${part} ${version ?? ""}`);
    return found;
  }

  /** The newest first. */
  #systems(abi: string): (Listed & { version: string })[] {
    const path = new RegExp(`^system-images;android-(\\d+)(?:\\.(\\d+))?;google_apis;${abi}$`);
    return this.#packages
      .flatMap((each) => {
        const [, level, minor] = path.exec(each.path) ?? [];
        const version = versionOf(Number(level ?? 0));
        if (!version) return [];
        const order = [Number(level), Number(minor ?? 0), ...each.revision];
        return [{ ...each, version, order }];
      })
      .sort((a, b) => newestFirst(a.order, b.order));
  }
}

async function readList(source: DownloadSource, url: string, signal: AbortSignal): Promise<string> {
  const { status, body } = await source.get(new URL(url), {}, signal);
  const parts: Uint8Array[] = [];
  let size = 0;
  for await (const part of body) {
    parts.push(part);
    size += part.byteLength;
    if (size > maxListBytes) throw new NoCatalogue("One of Google's lists is too long");
  }
  if (status !== 200) throw new NoCatalogue(`Google answered ${status}`);
  return Buffer.concat(parts).toString("utf8");
}

/** Rejects when Google cannot be reached, or the signal aborts. */
export async function readCatalogue(
  signal: AbortSignal,
  source: DownloadSource = httpsSource,
): Promise<AndroidCatalogue> {
  const limit = AbortSignal.any([signal, AbortSignal.timeout(listMs)]);
  return new AndroidCatalogue(
    await Promise.all(
      lists.map(async ({ url, files }) => ({ text: await readList(source, url, limit), files })),
    ),
  );
}
