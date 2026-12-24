const MiB = 1024 * 1024;
export const limits = {
  linux: 256 * MiB,
  windows: 160 * MiB,
  server: 160 * MiB,
  way: 24 * MiB,
  android: 200 * MiB,
  sidecar: 256,
  list: 4096,
  sums: 4096,
};
export const sumsName = "SHA256SUMS";
export const signatureName = "SHA256SUMS.sig";

export type ReleaseKind = "stable" | "nightly";

/** The file that holds the public key a build of each kind trusts. */
export const keyNames: Readonly<Record<ReleaseKind, string>> = {
  stable: "release-key.pub",
  nightly: "nightly-key.pub",
};

function stable(version: string) {
  return /^(?:0|[1-9]\d{0,2})(?:\.(?:0|[1-9]\d{0,2})){2}$/.test(version) && version !== "0.0.0";
}

function calendarDate(date: string) {
  const time = Date.parse(date.replace(/^(\d{4})(\d\d)(\d\d)$/, "$1-$2-$3T00:00:00Z"));
  return !Number.isNaN(time) && new Date(time).toISOString().replace(/\D/g, "").startsWith(date);
}

/** The parts of a nightly version, or undefined for any other text. */
export function parseNightly(version: string) {
  const match = /^([\d.]{5,11})-nightly\.(20\d{6})\.([1-9]\d?)$/.exec(version);
  if (!match || match[0] !== version) return;
  const [, base, date, number] = match;
  if (!stable(base) || !calendarDate(date)) return;
  return { base, date, number: Number(number) };
}

/** SemVer order of two nightly versions, for sorting the oldest first. */
export function compareNightlies(a: string, b: string) {
  const parts = [a, b].map((version) => {
    const nightly = parseNightly(version);
    if (!nightly) throw new Error("Expected a nightly version.");
    return [...nightly.base.split("."), nightly.date, nightly.number].map(Number);
  });
  const [left, right] = parts;
  const index = left.findIndex((part, i) => part !== right[i]);
  return index < 0 ? 0 : left[index] - right[index];
}

/** Which kind of release `version` is. Only a nightly version is a nightly. */
export function releaseKind(version: string): ReleaseKind {
  return parseNightly(version) ? "nightly" : "stable";
}

/** Whether `version` is one a release may have, stable or nightly. */
export function isReleaseVersion(version: string) {
  return stable(version) || !!parseNightly(version);
}

export function payload(version: string, bounds = limits) {
  if (!isReleaseVersion(version)) throw new Error("Invalid draft version.");
  const apk = `whaleshark-android-${version}.apk`;
  return [
    { group: "linux", name: `Whaleshark-${version}-x86_64.AppImage`, limit: bounds.linux },
    { group: "windows", name: `Whaleshark-Setup-${version}-x64.exe`, limit: bounds.windows },
    { group: "list", name: "server-release.json", limit: bounds.list },
    { group: "android", name: apk, limit: bounds.android },
    { group: "android", name: apk + ".sha256", limit: bounds.sidecar },
    ...["arm64", "x64"].map((arch) => ({
      group: "way",
      name: `whaleshark-guest-way-${version}-linux-${arch}.gz`,
      limit: bounds.way,
    })),
    ...["arm64", "x64"].map((group) => ({
      group,
      name: `whaleshark-server-${version}-linux-${group}.tar.gz`,
      limit: bounds.server,
    })),
  ];
}

const downloadsStart = "<!-- downloads -->";
const downloadsEnd = "<!-- end of downloads -->";

/** The notes of a release without the part that `downloads` wrote. Notes that do not hold the whole part stay as they are. */
export function withoutDownloads(notes: string) {
  const start = notes.indexOf(downloadsStart);
  const end = notes.indexOf(downloadsEnd, start);
  if (start < 0 || end < 0) return notes;
  return notes.slice(0, start) + notes.slice(end + downloadsEnd.length).trimStart();
}

/** Markdown with a link to the file of `version` for each system. The notes of a release begin with it. */
export function downloads(version: string) {
  const files = payload(version);
  const systems = { android: "Android", windows: "Windows", linux: "Linux" };
  const links = Object.entries(systems).map(([group, system]) => {
    const { name } = files.find((file) => file.group === group)!;
    return `- ${system}: [${name}](https://github.com/wilsonwan/whaleshark/releases/download/v${version}/${name})\n`;
  });
  return `${downloadsStart}

**Download**

${links.join("")}
Chrome and Android ask before an install. That is normal for an app that is not from a store.

${downloadsEnd}

`;
}

export function readSums(bytes: Buffer) {
  if (bytes.length > limits.sums) throw Error("Checksums too large.");
  const lines = bytes.toString("latin1").split("\n");
  const version = /^[a-f0-9]{64}  Whaleshark-([0-9a-z.-]{5,32})-x86_64\.AppImage$/.exec(
    lines[0],
  )?.[1];
  if (!version) throw Error("Unexpected release version.");
  const files = payload(version);
  if (lines.pop() !== "" || lines.length !== files.length)
    throw Error("Invalid release file count.");
  const entries = files.map((file, index) => {
    const line = lines[index];
    const digest = line.slice(0, 64);
    if (!/^[a-f0-9]{64}$/.test(digest) || line !== digest + "  " + file.name)
      throw Error("Invalid release checksum line.");
    return { ...file, digest };
  });
  return { version, entries };
}
