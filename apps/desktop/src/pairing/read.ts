import fs from "node:fs";
import os from "node:os";
import { delimiter, isAbsolute, join } from "node:path";
import { runLimited, type Spawn } from "../ssh/run-limited";
import { tailscaleMaxBytes, tailscaleTimeoutMs } from "../ssh/tailnet";
import { candidates, routes } from "./addresses";
import { computerName, pairingCode, validUser } from "./format";

function program(path: string | undefined, name: string) {
  for (const directory of path?.split(delimiter) ?? []) {
    if (!isAbsolute(directory)) continue;
    const file = join(directory, name);
    try {
      fs.accessSync(file, fs.constants.X_OK);
      if (fs.statSync(file).isFile()) return file;
    } catch {
      continue;
    }
  }
}

export async function readPairing(
  port: number,
  signal: AbortSignal,
  env: NodeJS.ProcessEnv,
  spawn?: Spawn,
  onScanStart?: () => void,
) {
  const user = os.userInfo().username;
  if (!validUser(user)) return { kind: "invalid-user" } as const;
  const name = computerName(os.hostname());
  const scan = program(env.PATH, "ssh-keyscan");
  if (!scan) return { kind: "missing" } as const;
  const options = { env, spawn, signal };
  const tailscale = program(env.PATH, "tailscale");
  const status = tailscale
    ? await runLimited(tailscale, ["status", "--json", "--peers=false"], {
        ...options,
        stdout: "complete",
        timeoutMs: tailscaleTimeoutMs,
        maxBytes: tailscaleMaxBytes,
      })
    : undefined;
  signal.throwIfAborted();
  const addresses = candidates(
    os.networkInterfaces(),
    routes(),
    status?.kind === "done" && status.exitCode === 0 ? status.output : "",
  );
  if (!addresses.length) return { kind: "no-address" } as const;
  onScanStart?.();
  const scans = await Promise.all(
    addresses.map(async (candidate) => {
      const result = await runLimited(
        scan,
        ["-T", "5", "-p", String(port), "-t", "ed25519,ecdsa,rsa", candidate.address],
        {
          ...options,
          stdout: "lines",
          timeoutMs: 10_000,
          maxBytes: 64 * 1024,
        },
      );
      return { ...candidate, output: result.kind === "done" ? result.output : "" };
    }),
  );
  signal.throwIfAborted();
  return pairingCode({ name, user, port }, scans);
}
