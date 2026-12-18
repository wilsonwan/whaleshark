import { draftRelease } from "./draft-release.ts";

const [, , folder, version] = process.argv;
if (!folder || !version || process.argv.length !== 4)
  throw new Error("Expected folder and version.");
draftRelease(folder, version, (command, args) => {
  console.log("Test only", command, ...args);
  return { status: 0, stdout: Buffer.from("[]"), stderr: Buffer.alloc(0) };
});
