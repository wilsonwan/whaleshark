import { constants, open } from "node:fs/promises";
import { errorCode } from "@whaleshark/protocol";
import { checkExit, type Repository, type Run } from "./git-target.ts";
import { MethodError } from "./method-error.ts";

const names: readonly RegExp[] = [
  /^\.env$/,
  /^\.env\.(?!(?:.*\.)?(?:example|sample|template)$)/,
  /\.(?:pem|key|p12|pfx|jks|keystore)$/,
  /^id_(?:rsa|dsa|ecdsa|ed25519)(?!.*\.pub$)(?:_sk)?(?:$|[._-])/,
  /^\.npmrc$/,
  /^\.netrc$/,
  /^credentials\.json$/,
];

const keyStart = "-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----|PuTTY-User-Key-File-";
const startsWithKey = new RegExp(`^\\s*(?:${keyStart})`);
const lineWithKey = new RegExp(`^[-+ ]?\\s*(?:${keyStart})`, "m");

const startBytes = 256;
const readsAtOnce = 32;
const maxUntrackedBytes = 32 * 1024 * 1024;

export const secretOmission = "likely holds a secret";

/** Whether a file of this name most likely holds a secret. Only the last part of the path counts. */
export function hasSecretName(path: string) {
  const name = path.slice(path.lastIndexOf("/") + 1).toLowerCase();
  return names.some((pattern) => pattern.test(name));
}

/** Whether a line of a patch begins a private key. */
export const patchHoldsKey = (patch: string) => lineWithKey.test(patch);

async function startsAsKey(file: Buffer) {
  // Without O_NONBLOCK, opening a named pipe waits for a writer.
  const flags = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;
  const handle = await open(file, flags).catch(() => undefined);
  if (handle === undefined) return false;
  try {
    if (!(await handle.stat()).isFile()) return false;
    const { buffer, bytesRead } = await handle.read(Buffer.alloc(startBytes), 0, startBytes, 0);
    return startsWithKey.test(
      buffer
        .subarray(0, bytesRead)
        .toString()
        .replace(/^\uFEFF/, ""),
    );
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
export async function untrackedSecrets(
  run: Run,
  repository: Repository,
  folders: readonly string[],
) {
  const output = await run({
    cwd: repository.root,
    args: ["ls-files", "--others", "--exclude-standard", "-z"],
    maxStdout: maxUntrackedBytes,
    overflow: "cut",
  });
  checkExit(output, { folders });
  if (output.cut)
    throw new MethodError(
      errorCode.tooLarge,
      "The repository has too many new files to check them all. Stage the files by name, or use a terminal.",
    );
  const paths: Buffer[] = [];
  for (let from = 0, end; (end = output.stdout.indexOf(0, from)) !== -1; from = end + 1)
    paths.push(output.stdout.subarray(from, end));
  return likelySecrets(repository.root, paths);
}
