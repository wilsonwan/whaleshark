import { closeSync, openSync, readSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import {
  bundleArchs,
  maxReleaseListBytes,
  parseServerRelease,
  serverReleaseUrl,
  type BundleArch,
  type ServerRelease,
} from "../packages/server-release/src/release.ts";
import {
  cancelUpdateScript,
  cannotStart,
  handOverScript,
  hurryUpdateScript,
  lingerScript,
  prefix,
  probeScript,
  rollbackScript,
  scripts,
  updateCodes,
} from "../packages/server-release/src/setup.ts";

export function readRelease(path: string) {
  const fd = openSync(path, "r");
  try {
    const buffer = Buffer.alloc(maxReleaseListBytes + 1);
    let length = 0;
    while (length < buffer.length) {
      const n = readSync(fd, buffer, length, buffer.length - length, null);
      if (!n) break;
      length += n;
    }
    if (length > maxReleaseListBytes) throw new Error("The release list is too large.");
    return parseServerRelease(buffer.toString("utf8", 0, length));
  } finally {
    closeSync(fd);
  }
}

export function input(script: string) {
  const text = prefix + script + "\n";
  if (Buffer.byteLength(text) > 16384) throw new Error("Setup input exceeds 16 KiB.");
  return text;
}

export const fixed = {
  probe: probeScript,
  linger: lingerScript,
  preview: rollbackScript(true),
  rollback: rollbackScript(false),
};

const literal = (text: string) => JSON.stringify(text).replaceAll("$", () => "\\$");
export const packageLine = "package io.github.wilsonwan.whaleshark.setup\n";

function template(script: string, run: string) {
  const text = input(script);
  const at = text.indexOf(`\nrun='${run}'\n`);
  if (at < 0) throw new Error("Missing setup run id");
  const start = at + "\nrun='".length;
  return `Script(${literal(text.slice(0, start))}, ${literal(text.slice(start + run.length))})`;
}

/** A run id that no hash or size in a script can hold by chance. */
const placeholder = "fedcba987654";
const handOverChoices = "by='person'\nnow='no'\nreplaces='none'\n";

/** The hand-over script as the text around each run id, and the choices as one part between two. */
function handOverTemplate(release: ServerRelease, arch: BundleArch) {
  const text = input(handOverScript(release, arch, placeholder, { by: "person", now: false }));
  const [before, after, ...more] = text.split(handOverChoices);
  if (before === undefined || after === undefined || more.length > 0)
    throw new Error("Missing hand-over choices");
  const pieces = (part: string) => `listOf(${part.split(placeholder).map(literal).join(", ")})`;
  return `HandOverScript(${pieces(before)}, ${pieces(after)})`;
}

function updateTemplate(script: (id: string) => string) {
  const [before, after, ...more] = input(script(placeholder)).split(placeholder);
  if (before === undefined || after === undefined || more.length > 0)
    throw new Error("Expected one update id");
  return `Script(${literal(before)}, ${literal(after)})`;
}

export function releaseSource(release: ServerRelease) {
  const run = "000000000000";
  const files = bundleArchs.map((arch) => {
    const { name, size, sha256 } = release.files[`linux-${arch}`];
    const url = serverReleaseUrl(release.version, arch);
    const commands = scripts(release, arch, run, url);
    return `${arch} = ReleaseFile(${literal(name)}, ${size}, ${literal(sha256)}, ${literal(url)},
        stage = ${template(commands.stage, run)},
        install = ${template(commands.install, run)},
        installIfStopped = ${template(commands.installIfStopped, run)},
        handOver = ${handOverTemplate(release, arch)})`;
  });
  return `ServerRelease(${literal(release.version)},\n    ${files.join(",\n    ")})`;
}

export function exportSetup(output: string, list?: string, version?: string) {
  const path = join(output, "CarriedServerRelease.kt");
  rmSync(path, { force: true });
  const record = list === undefined ? undefined : readRelease(list);
  if (record && version !== undefined && record.version !== version)
    throw Error("Wrong server release version for Android.");
  const release = record ? releaseSource(record) : "null";
  const constants = Object.entries(fixed).map(
    ([name, script]) => `internal const val ${name}Input = ${literal(input(script))}`,
  );
  mkdirSync(output, { recursive: true });
  writeFileSync(
    path,
    `${packageLine}
object CarriedServerRelease {
    val release: ServerRelease? = ${release}
}

internal const val CANNOT_START = ${cannotStart}
internal const val UPDATE_CHANGED = ${updateCodes.changed}
internal const val UPDATE_NOT_TAKEN = ${updateCodes.notTaken}
internal const val UPDATE_TOO_LATE = ${updateCodes.tooLate}
internal const val MISSING_STAGE = ${updateCodes.missingStage}
internal val cancelUpdateInput = ${updateTemplate(cancelUpdateScript)}
internal val hurryUpdateInput = ${updateTemplate(hurryUpdateScript)}
${constants.join("\n")}
`,
  );
}
