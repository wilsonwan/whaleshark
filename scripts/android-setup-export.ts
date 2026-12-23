import { closeSync, openSync, readSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import {
  bundleArchs,
  maxReleaseListBytes,
  parseServerRelease,
  serverReleaseUrl,
  type ServerRelease,
} from "../packages/server-release/src/release.ts";
import {
  cannotStart,
  lingerScript,
  prefix,
  probeScript,
  rollbackScript,
  scripts,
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

export function releaseSource(release: ServerRelease) {
  const run = "000000000000";
  const files = bundleArchs.map((arch) => {
    const { name, size, sha256 } = release.files[`linux-${arch}`];
    const url = serverReleaseUrl(release.version, arch);
    const commands = scripts(release, arch, run, url);
    return `${arch} = ReleaseFile(${literal(name)}, ${size}, ${literal(sha256)}, ${literal(url)},
        stage = ${template(commands.stage, run)},
        install = ${template(commands.install, run)},
        installIfStopped = ${template(commands.installIfStopped, run)})`;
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
${constants.join("\n")}
`,
  );
}
