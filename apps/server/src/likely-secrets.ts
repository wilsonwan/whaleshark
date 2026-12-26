import { constants, open } from "node:fs/promises";
import { errorCode } from "@whaleshark/protocol";
import { checkExit, type Repository, type Run } from "./git-target.ts";
import { MethodError } from "./method-error.ts";
import { hasSecretName, isPrivateKey } from "./secret-files.ts";

export const keyPrefixBytes = 256;
const readsAtOnce = 32;
const maxNewFileBytes = 32 * 1024 * 1024;

export const secretOmission = "likely holds a secret";

async function startsAsKey(file: Buffer) {
  // Without O_NONBLOCK, opening a named pipe waits for a writer.
  const flags = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;
  const handle = await open(file, flags).catch(() => undefined);
  if (handle === undefined) return false;
  try {
    if (!(await handle.stat()).isFile()) return false;
    const { buffer, bytesRead } = await handle.read(
      Buffer.alloc(keyPrefixBytes),
      0,
      keyPrefixBytes,
      0,
    );
    return isPrivateKey(buffer.subarray(0, bytesRead).toString());
  } catch {
    return false;
  } finally {
    await handle.close();
  }
}

/** Those of the new files that most likely hold a secret. The paths start at `root`. */
export async function likelySecrets(root: string, paths: readonly Buffer[]): Promise<Buffer[]> {
  const found: Buffer[] = [];
  for (let from = 0; from < paths.length; from += readsAtOnce) {
    const part = paths.slice(from, from + readsAtOnce);
    const secret = await Promise.all(
      part.map(
        async (path) =>
          hasSecretName(path.toString("latin1")) ||
          startsAsKey(Buffer.concat([Buffer.from(`${root}/`), path])),
      ),
    );
    found.push(...part.filter((_, index) => secret[index]));
  }
  return found;
}

/** The new files that `git add --all` would take and that most likely hold a secret. */
export async function newFileSecrets(run: Run, repository: Repository, folders: readonly string[]) {
  const paths: Buffer[] = [];
  let remaining = maxNewFileBytes;
  for (const args of [
    ["ls-files", "--others", "--exclude-standard", "-z"],
    [
      "-c",
      "diff.autoRefreshIndex=false",
      "diff",
      "--ita-invisible-in-index",
      "--no-renames",
      "--diff-filter=A",
      "--name-only",
      "-z",
    ],
  ]) {
    const output = await run({ cwd: repository.root, args, maxStdout: remaining, overflow: "cut" });
    checkExit(output, { folders });
    if (output.cut)
      throw new MethodError(
        errorCode.tooLarge,
        "The repository has too many new files to check them all. Stage the files by name, or use a terminal.",
      );
    remaining -= output.stdout.length;
    for (let from = 0, end; (end = output.stdout.indexOf(0, from)) !== -1; from = end + 1)
      paths.push(output.stdout.subarray(from, end));
  }
  return likelySecrets(repository.root, paths);
}
