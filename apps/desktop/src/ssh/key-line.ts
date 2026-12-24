import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { linux } from "../platform";
import type { MachineEntry } from "./entry";
import { readConfig, type TailnetDeps } from "./tailnet";

/** Null when this computer has no key that could be let in. */
export interface KeyCommand {
  command: string | null;
}

export type KeyLine = (entry: MachineEntry) => Promise<string | undefined>;

const maxKeyLength = 16 * 1024;
const keyPattern = /^([a-z0-9@.-]+) ([A-Za-z0-9+/]+={0,2})(?: (.*))?$/;

/** A public key as `authorized_keys` holds it, with a comment that is safe in a shell command. */
export function publicKeyLine(file: string): string | undefined {
  const [, type = "", encoded = "", comment = ""] = keyPattern.exec(file.trim()) ?? [];
  const blob = Buffer.from(encoded, "base64");
  // The key repeats its type behind four bytes of length.
  if (blob.length < 4 || blob.subarray(4, 4 + blob.readUInt32BE(0)).toString() !== type)
    return undefined;
  const name = comment.replace(/[^A-Za-z0-9@._-]+/g, "-").slice(0, 64);
  return [type, encoded, name].filter(Boolean).join(" ");
}

/** What a person runs on a computer to let the key in. `line` holds no quote. */
export function letInCommand(line: string): string {
  return `mkdir -p -m 700 ~/.ssh && printf '\\n%s\\n' '${line}' >> ~/.ssh/authorized_keys && chmod 600 ~/.ssh/authorized_keys`;
}

/**
 * The public half of the first key that `ssh` would offer for the connection. It reads files that
 * end in `.pub` and no private key.
 */
export async function keyLine(
  entry: MachineEntry,
  config: TailnetDeps,
  home = homedir(),
): Promise<string | undefined> {
  const { paths } = config.platform ?? linux;
  const run = await readConfig(entry, config);
  const configured = run.kind === "done" && run.exitCode === 0 ? run.output.split("\n") : [];
  const files = [
    ...(entry.identityFile ? [entry.identityFile] : []),
    ...configured
      .filter((line) => line.startsWith("identityfile "))
      .map((line) => line.slice("identityfile ".length).trim()),
  ];
  for (const file of files) {
    const path = /^~[\\/]/.test(file) ? paths.join(home, file.slice(2)) : file;
    const text = await readFile(`${path}.pub`, "utf8").catch(() => "");
    const line = text.length <= maxKeyLength ? publicKeyLine(text) : undefined;
    if (line) return line;
  }
}
