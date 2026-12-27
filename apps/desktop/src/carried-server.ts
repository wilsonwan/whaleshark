import {
  maxReleaseListBytes,
  parseServerRelease,
  releaseListFileName,
} from "@whaleshark/server-release";

import { parseVersion } from "@whaleshark/protocol";
import { spawn } from "node:child_process";
import { join } from "node:path";
import { readBounded } from "./bounded-file";
import type { Instance } from "./instance";
import { plainText } from "./ssh/text";

interface CarriedServer {
  folder: string;
  version: string;
  entry: string;
}

export function carriedServer(
  packaged: boolean,
  instance: Instance,
  resources: string,
  log: (line: string) => void,
): CarriedServer | undefined {
  if (!packaged || instance.kind !== "default") return;
  const folder = join(resources, "server");
  try {
    const { version, entry } = JSON.parse(
      readBounded(join(folder, "bundle.json"), 4 * 1024 * 1024),
    ) as { version?: unknown; entry?: unknown };
    if (
      typeof version === "string" &&
      Buffer.byteLength(version) <= 64 &&
      parseVersion(version) &&
      typeof entry === "string" &&
      Buffer.byteLength(entry) <= 512 &&
      entry
        .split("/")
        .every((part) => part && part !== "." && part !== ".." && !part.includes("\0"))
    ) {
      return { folder, version, entry };
    }
  } catch {
    return unavailable();
  }
  unavailable();
  function unavailable(): undefined {
    log("Cannot read a valid carried server manifest. Server installation is unavailable.");
  }
  return;
}

export type InstallResult = { ok: true; message?: string } | { ok: false; message: string };

const maxOutput = 64 * 1024;

function runInstaller(
  { folder, entry }: CarriedServer,
  home: string,
  environment: NodeJS.ProcessEnv,
) {
  const env = { ...environment };
  delete env.NODE_OPTIONS;
  delete env.ELECTRON_RUN_AS_NODE;
  return new Promise<InstallResult>((resolve) => {
    const child = spawn(
      join(folder, "node"),
      ["--disable-sigusr1", join(folder, entry), "install"],
      {
        cwd: home,
        env,
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    let output = Buffer.alloc(0);
    const append = (chunk: Buffer) => {
      const tail = chunk.subarray(-maxOutput);
      output = Buffer.concat([
        output.subarray(Math.max(0, output.length + tail.length - maxOutput)),
        tail,
      ]);
    };
    child.stdout.on("data", append);
    child.stderr.on("data", append);
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
      child.stdout.destroy();
      child.stderr.destroy();
    }, 180_000);
    child.once("error", () => {
      clearTimeout(timer);
      resolve({ ok: false, message: "Could not start the server installer." });
    });
    child.once("close", (code, signal) => {
      clearTimeout(timer);
      if (timedOut)
        return resolve({ ok: false, message: "Server installation timed out after 3 minutes." });
      if (code === 0) {
        const command = output.toString().match(/: (sudo loginctl enable-linger .+)/u)?.[1];
        if (!command) return resolve({ ok: true });
        return resolve({
          ok: true,
          message:
            "The server starts at your first login and stops at your last logout. " +
            `Ask an administrator to run ${plainText(command)}`,
        });
      }
      if (code === 8)
        return resolve({ ok: false, message: "This computer already runs a newer server." });
      const reason = code === null ? signal : `exit code ${code}`;
      const prefix = `Server installation failed (${reason}).\n`;
      const tail = plainText(output.toString().replace(/\r\n?/g, "\n"))
        .trimEnd()
        .split("\n")
        .slice(-20)
        .join("\n");
      resolve({ ok: false, message: prefix + tail.slice(prefix.length - 4000) });
    });
  });
}

export function installer(
  server: CarriedServer,
  home: string,
  env: NodeJS.ProcessEnv,
  onSuccess: () => string | undefined,
) {
  let pending: Promise<InstallResult> | undefined;
  return () => {
    pending ??= runInstaller(server, home, env)
      .then((result): InstallResult => {
        if (!result.ok) return result;
        const message = [result.message, onSuccess()].filter(Boolean).join("\n");
        return message ? { ok: true, message } : result;
      })
      .finally(() => {
        pending = undefined;
      });
    return pending;
  };
}

export function carriedRelease(
  packaged: boolean,
  resources: string,
  appVersion: string,
  server?: { version: string },
) {
  if (!packaged || (server && appVersion !== server.version)) return;
  try {
    const release = parseServerRelease(
      readBounded(join(resources, releaseListFileName), maxReleaseListBytes),
    );
    if (release.version === appVersion) return release;
  } catch {
    return;
  }
  return;
}
