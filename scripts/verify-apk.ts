import { verifyApkReleaseKey } from "./android-release-key-export.ts";
import { verifyNamedFiles } from "./apk-named-files.ts";
import { certificateFiles, verifyApk, verifyIdentity, verifySchemes } from "./apk-certificate.ts";
import { releaseKind } from "./release-manifest.ts";
import { appVersion, buildVersion } from "./release-version.ts";

try {
  const [, , apk, certificate] = process.argv;
  if (!apk) throw new Error("Usage: node scripts/verify-apk.ts <apk> [<expected-file>]");
  const version = buildVersion(appVersion(), process.env);
  const kind = releaseKind(version);
  verifyIdentity(apk, version);
  verifyApk(apk, certificate ?? certificateFiles[kind], undefined, undefined, kind);
  verifySchemes(apk);
  verifyNamedFiles(apk);
  if (!verifyApkReleaseKey(apk, kind))
    console.log("There is no release key yet, so this APK offers only the release page.");
} catch (error) {
  console.error((error as Error).message);
  process.exitCode = 1;
}
