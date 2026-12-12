import { verifyApk } from "./apk-certificate.ts";

try {
  const [, , apk, expected] = process.argv;
  if (!apk || !expected) throw new Error("Usage: node scripts/verify-apk.ts <apk> <expected-file>");
  verifyApk(apk, expected);
} catch (error) {
  console.error((error as Error).message);
  process.exitCode = 1;
}
