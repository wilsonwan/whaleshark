import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vite-plus/test";
import { prefix, SetupError } from "../apps/desktop/src/setup/run";
import {
  probeScript,
  lingerScript,
  rollbackScript,
  scripts,
} from "../apps/desktop/src/setup/scripts";
import { serverReleaseFileName, type BundleArch } from "../packages/server-release/src/release";
import { probeScript as sharedProbe } from "../packages/server-release/src/setup";
import { exportExamples } from "../scripts/android-setup-examples";

test("Android examples contain the exact shell input and checked test bundles", ({
  onTestFinished,
}) => {
  const root = mkdtempSync(join(tmpdir(), "setup-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  exportExamples(root);
  const resource = (key: string) => readFileSync(join(root, "resources", key));
  function check(key: string, script: string) {
    expect(resource(key)).toEqual(Buffer.from(prefix + script + "\n"));
  }
  // The desktop reports a damaged install after what both apps read.
  check("probe", sharedProbe);
  expect(probeScript.startsWith(sharedProbe.replace(/exit 0$/, ""))).toBe(true);
  check("linger", lingerScript);
  check("preview", rollbackScript(true));
  check("rollback", rollbackScript(false));

  const version = "1.2.3+fixture";
  const file = (arch: BundleArch) => {
    const data = resource(arch + ".tar.gz");
    return {
      name: serverReleaseFileName(version, arch),
      size: data.length,
      sha256: createHash("sha256").update(data).digest("hex"),
    };
  };
  const release = { version, files: { "linux-x64": file("x64"), "linux-arm64": file("arm64") } };
  for (const arch of ["x64", "arm64"] as const) {
    expect(() => scripts(release, arch, "invalid")).toThrow(SetupError);
    for (const run of ["000000000000", "ffffffffffff"]) {
      for (const [name, script] of Object.entries(scripts(release, arch, run))) {
        check(`fixture-${arch}-${name}-${run}`, script);
      }
    }
  }
});
