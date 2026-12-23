import { signNightly } from "./nightly-signing.ts";

try {
  const [, , folder, version] = process.argv;
  if (!folder || !version || process.argv.length !== 4)
    throw new Error("Expected folder and version.");
  signNightly(folder, version, process.env.NIGHTLY_SIGNING_KEY);
} catch (error) {
  console.error((error as Error).message);
  process.exitCode = 1;
}
