import {
  buildSignedApk,
  checkSigning,
  cleanSigningFiles,
  packageApk,
  writeKeystore,
} from "./android-signing.ts";
import { checkVersion } from "./release-version.ts";

try {
  const env = process.env;
  switch (process.argv[2]) {
    case "version":
      checkVersion(env.RELEASE_VERSION ?? "");
      break;
    case "keystore":
      writeKeystore(env);
      break;
    case "build":
      buildSignedApk(env);
      break;
    case "package":
      await packageApk();
      break;
    case "check":
      checkSigning(env);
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
