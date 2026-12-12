import { checkReleaseFolder } from "./release-contents.ts";

try {
  const args = process.argv.slice(2);
  const unsigned = args[0] === "--unsigned-draft";
  if (unsigned) args.shift();
  if (args.length !== 1 || !args[0] || args[0].startsWith("-"))
    throw new Error("Usage: pnpm release:check [--unsigned-draft] <folder>");
  const version = checkReleaseFolder(args[0], unsigned);
  console.log(
    `Checked Whaleshark ${version} (${unsigned ? "unsigned draft" : "signature verified"}).`,
  );
} catch (error) {
  console.error((error as Error).message);
  process.exitCode = 1;
}
