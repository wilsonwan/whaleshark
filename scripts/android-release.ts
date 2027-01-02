import {
  buildSignedApk,
  checkDebugBuilds,
  checkSigning,
  cleanSigningFiles,
  compileRelease,
  packageApk,
  signingList,
  writeKeystore,
} from "./android-signing.ts";
import { buildVersion, checkVersion, repositoryVersion } from "./release-version.ts";

try {
  const env = process.env;
  switch (process.argv[2]) {
    case "version":
      checkVersion(env.RELEASE_VERSION ?? "", buildVersion(repositoryVersion(), env));
      signingList(env);
      break;
    case "keystore":
      writeKeystore(env);
      break;
    case "build":
      buildSignedApk(env);
      break;
    case "package":
      await packageApk(env);
      break;
    case "debug":
      checkDebugBuilds(env);
      break;
    case "compile":
      await compileRelease(env);
      break;
    case "check":
      await checkSigning(env);
      break;
    case "clean":
      cleanSigningFiles(env);
      break;
    default:
      throw new Error("Unknown Android release step.");
  }
} catch (error) {
  console.error((error as Error).message);
  process.exitCode = 1;
}
