import { realpathSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { entryPath } from "../paths.ts";
import type { PhonesOptions } from "./phones.ts";
import { phoneProgram } from "./program.ts";

/**
 * Phones for the account the server runs as. Undefined when `HOME` is not that account's home
 * folder, as in a test: the SSH server reads the keys of the account, and never those of `HOME`.
 */
export function accountPhones(parts: {
  dataDir: string;
}): Pick<PhonesOptions, "home" | "program"> | undefined {
  const home = userInfo().homedir;
  if (!sameFolder(homedir(), home)) return undefined;
  return {
    home,
    program: () =>
      phoneProgram({
        entry: entryPath,
        node: process.execPath,
        dataDir: parts.dataDir,
        home,
        env: process.env,
      }),
  };
}

function sameFolder(a: string, b: string): boolean {
  try {
    return realpathSync(a) === realpathSync(b);
  } catch {
    return false;
  }
}
