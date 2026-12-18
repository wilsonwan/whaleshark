import { createHash } from "node:crypto";
import { createReadStream, renameSync, rmSync } from "node:fs";
import { createGunzip } from "node:zlib";
import { DownloadError, openPartFile } from "../dictation/downloads.ts";
import type { AddressedFile, StoredFile } from "../dictation/models.ts";
import { readTarMember } from "./tar.ts";

export interface RuntimeLibrary extends StoredFile {
  /** Its path in the archive. */
  member: string;
}

/** The voice's native runtime: a gzipped tar archive and the one library in it the voice loads. */
export interface VoiceRuntime {
  archive: AddressedFile;
  /** Its `file` is the name the voice's Node add-on loads it by. */
  library: RuntimeLibrary;
}

export const voiceRuntimeVersion = "1.31.1";

const release = `https://github.com/microsoft/onnxruntime/releases/download/v${voiceRuntimeVersion}`;

function runtime(
  cpu: string,
  archive: Omit<StoredFile, "file">,
  library: Omit<StoredFile, "file">,
): VoiceRuntime {
  const name = `onnxruntime-linux-${cpu}-${voiceRuntimeVersion}`;
  return {
    archive: { file: `${name}.tgz`, url: `${release}/${name}.tgz`, ...archive },
    library: {
      file: "libonnxruntime.so.1",
      member: `${name}/lib/libonnxruntime.so.${voiceRuntimeVersion}`,
      ...library,
    },
  };
}

/**
 * ONNX Runtime's CPU builds for Linux, from its GitHub release of the version onnxruntime-node is
 * built against, by `<platform>-<arch>` as Node names them. Each size and SHA-256 is the one the
 * release's file gave on 2026-12-16.
 */
export const voiceRuntimes: Readonly<Record<string, VoiceRuntime>> = {
  "linux-x64": runtime(
    "x64",
    {
      bytes: 11413655,
      sha256: "c849e36a1ef3e22d4ff217b9d1ce4a3cf5b9467b975610913ae959ad5b16bdc9",
    },
    {
      bytes: 29345384,
      sha256: "a96f132e5eb5ca04e23a7d2fc1078fb95aa591e8d71d0f237702ece3a1e0f4ea",
    },
  ),
  "linux-arm64": runtime(
    "aarch64",
    {
      bytes: 10332381,
      sha256: "5317505e2da99be65f8e2775ba3c2afd6d2961fd78aba1bd8f56159f48820c78",
    },
    {
      bytes: 25266408,
      sha256: "7e17c55d675be73f67a218dbecb55522395f61dafb3da03ebc7ade56a4c2f813",
    },
  ),
};

/**
 * The runtime the voice downloads on this platform. On a platform with none, the voice loads the
 * library that onnxruntime-node ships.
 */
export function voiceRuntimeFor(platform: string, arch: string): VoiceRuntime | undefined {
  return voiceRuntimes[`${platform}-${arch}`];
}

function gunzipped(path: string): AsyncIterable<Buffer> {
  const gunzip = createGunzip();
  const source = createReadStream(path);
  source.on("error", (error) => gunzip.destroy(error));
  return source.pipe(gunzip);
}

/**
 * Writes the library from the archive to `destination`, through a `.part` beside it that is
 * renamed only once its size and SHA-256 match. Rejects with a `DownloadError`
 * `checksum_mismatch` when they do not or the archive does not hold it, and leaves no `.part`.
 */
export async function unpackLibrary(
  archive: string,
  library: RuntimeLibrary,
  destination: string,
): Promise<void> {
  const part = `${destination}.part`;
  const hash = createHash("sha256");
  let size = 0;
  let found = false;
  try {
    const writer = await openPartFile(part, false);
    try {
      found = await readTarMember(gunzipped(archive), library.member, async (chunk) => {
        size += chunk.length;
        if (size > library.bytes) return;
        hash.update(chunk);
        await writer.write(chunk);
      });
    } finally {
      await writer.close();
    }
    if (!found || size !== library.bytes || hash.digest("hex") !== library.sha256) {
      throw new DownloadError(
        "checksum_mismatch",
        `The archive's ${library.file} does not match its checksum`,
      );
    }
    renameSync(part, destination);
  } catch (error) {
    rmSync(part, { force: true });
    throw error;
  }
}
