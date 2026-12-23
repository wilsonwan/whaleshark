import type { HostKey } from "@whaleshark/protocol";
import { createHash } from "node:crypto";
import { linux } from "../platform";
import { runLimited } from "./run-limited";
import { parseConfigView, readConfig, type HostTarget, type TailnetDeps } from "./tailnet";

const searchTimeoutMs = 5_000;
const searchMaxBytes = 256 * 1024;
const defaultPort = 22;

export type KnownKeys = (target: HostTarget) => Promise<HostKey[]>;

export const sameHostKey = (a: HostKey, b: HostKey) => a.type === b.type && a.encoded === b.encoded;

/** `fingerprint` is as `ssh` shows it, with the name of its hash in front. */
export function hasFingerprint({ encoded }: HostKey, fingerprint: string): boolean {
  const key = Buffer.from(encoded, "base64");
  if (fingerprint.startsWith("MD5:"))
    return createHash("md5").update(key).digest("hex") === fingerprint.slice(4).replaceAll(":", "");
  const hash = createHash("sha256").update(key).digest("base64").replace(/=+$/, "");
  return fingerprint === `SHA256:${hash}`;
}

/** The files and the name under which `ssh` looks for a host's keys, from the output of `ssh -G`. */
function whereKeysAre(output: string): { files: string[]; name: string } | undefined {
  const value = (option: string) =>
    output
      .split("\n")
      .find((line) => line.startsWith(`${option} `))
      ?.slice(option.length + 1)
      .trim();
  const { hostname, port } = parseConfigView(output);
  if (hostname === undefined) return undefined;
  const alias = value("hostkeyalias");
  const plain = port === undefined || port === defaultPort;
  return {
    // `ssh -G` prints several paths on one line, and leaves the blanks inside one as they are.
    files: ["userknownhostsfile", "globalknownhostsfile"]
      .flatMap((option) => value(option)?.split(/ (?=\/|~|[A-Za-z]:|__)/) ?? [])
      .filter((file) => file !== "none"),
    name: alias ?? (plain ? hostname : `[${hostname}]:${port}`),
  };
}

/**
 * The host keys that this computer accepts at an address from connections it made before. It reads
 * files and connects to nothing. Empty when nothing is known, or it cannot tell.
 */
export async function knownKeys(target: HostTarget, deps: TailnetDeps): Promise<HostKey[]> {
  const run = await readConfig(target, deps);
  const where = run.kind === "done" && run.exitCode === 0 ? whereKeysAre(run.output) : undefined;
  if (!where) return [];
  const ssh = (await deps.gate?.current()) ?? { ok: true };
  const program = ("program" in ssh && ssh.program) || "ssh";
  const found = await Promise.all(
    where.files.map((file) =>
      runLimited(program.replace(/ssh(\.exe)?$/i, "ssh-keygen$1"), ["-F", where.name, "-f", file], {
        timeoutMs: searchTimeoutMs,
        maxBytes: searchMaxBytes,
        env: deps.env,
        platform: deps.platform ?? linux,
        spawn: deps.spawn,
        signal: deps.signal,
        stdout: "complete",
      }),
    ),
  );
  const accepted: HostKey[] = [];
  const revoked: HostKey[] = [];
  for (const search of found) {
    if (search.kind !== "done" || search.exitCode !== 0) continue;
    for (const line of search.output.split("\n")) {
      const [, marker, type, encoded] =
        /^(?:(@\S+) )?[^#@\s]\S*\s+([a-z0-9@.-]+)\s+([A-Za-z0-9+/]+=*)(?:\s|$)/.exec(line) ?? [];
      if (!type || !encoded) continue;
      if (marker === undefined) accepted.push({ type, encoded });
      else if (marker === "@revoked") revoked.push({ type, encoded });
    }
  }
  return accepted.filter((key) => !revoked.some((bad) => sameHostKey(bad, key)));
}
