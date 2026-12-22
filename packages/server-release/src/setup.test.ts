import { expect, test } from "vite-plus/test";
import { scripts, SetupError } from "./setup";
import {
  maxReleaseFileBytes,
  serverReleaseFileName,
  serverReleaseUrl,
  type BundleArch,
  type ServerRelease,
} from "./release";

const id = "012345abcdef";
const version = "2.0.0+test";
const record = { size: 123, sha256: "a".repeat(64) };
const release: ServerRelease = {
  version,
  files: {
    "linux-x64": { ...record, name: serverReleaseFileName(version, "x64") },
    "linux-arm64": { ...record, name: serverReleaseFileName(version, "arm64"), size: 321 },
  },
};
test("the only substituted script values come from a checked release and a new run id", () => {
  const first = scripts(release, "x64", id);
  expect(first).toEqual(scripts(release, "x64", id));
  expect(first.install).not.toContain("STAGED");
  expect(first.stage).toContain("head -c");
  expect(first.stage).toContain("tar --no-same-owner --no-same-permissions -xzf");
  expect(first.stage).toContain(`url='${serverReleaseUrl(version, "x64")}'`);
  expect(first.stage).toContain(`run='${id}'`);
  expect(first.stage).not.toContain("\r");
  expect(scripts(release, "arm64", id).stage).toContain("size='321'");
  for (const bad of ["a b", "'", "$(a)", "\\", "\n"]) {
    expect(() => scripts(release, "x64", id + bad)).toThrow(SetupError);
    expect(() => scripts({ ...release, version: version + bad }, "x64", id)).toThrow();
    expect(() => scripts(release, "x64", id, serverReleaseUrl(version, "x64") + bad)).toThrow();
    for (const key of ["name", "sha256", "size"]) {
      const file = { ...release.files["linux-x64"], [key]: bad };
      expect(() =>
        scripts({ ...release, files: { ...release.files, "linux-x64": file } }, "x64", id),
      ).toThrow();
    }
  }
  for (const size of [0, 1.5, maxReleaseFileBytes + 1]) {
    const file = { ...release.files["linux-x64"], size };
    expect(() =>
      scripts({ ...release, files: { ...release.files, "linux-x64": file } }, "x64", id),
    ).toThrow();
  }
  expect(() => scripts(release, "x64", id, serverReleaseUrl(version, "arm64"))).toThrow();
});

test("an unsupported CPU is a setup error", () => {
  expect(() => scripts(release, "riscv64" as BundleArch, id)).toThrow(SetupError);
});

test("only a stage asked to report a missing archive keeps the headers and prints MISSING", () => {
  const plain = scripts(release, "x64", id);
  const reporting = scripts(release, "x64", id, undefined, true);
  expect(plain.stage).not.toContain("MISSING");
  expect(plain.stage).not.toContain(" -D ");
  expect(reporting.stage).toContain(`-D "$stage/headers" "$url"`);
  expect(reporting.stage).toContain("echo 'MISSING'");
  expect(reporting.install).toBe(plain.install);
  expect(reporting.installIfStopped).toBe(plain.installIfStopped);
});
