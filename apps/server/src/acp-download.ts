import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import {
  chmodSync,
  createReadStream,
  createWriteStream,
  existsSync,
  mkdirSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
} from "node:fs";
import { mkdir, open, writeFile } from "node:fs/promises";
import { dirname, join, relative, sep } from "node:path";
import { Transform, Readable } from "node:stream";
import type { ReadableStream as NodeStream } from "node:stream/web";
import { pipeline } from "node:stream/promises";
import { createGunzip } from "node:zlib";
import { errorCode, type AcpEntry } from "@whaleshark/protocol";
import { bzip2Program, distributionFormat, maxAcpTransfer, safeMember } from "./acp-registry.ts";
import { makePrivateFolder } from "./dictation/private-folder.ts";
import { MethodError } from "./method-error.ts";
import { unpackFile } from "./unpack.ts";
import { zipEntries } from "./zip.ts";

const expanded = 4 * 1024 ** 3;
const maxEntries = 32768;

function fail(message: string): never {
  throw new MethodError(errorCode.invalidParams, message);
}

function bound(limit: number, hash?: ReturnType<typeof createHash>) {
  let total = 0;
  return new Transform({
    transform(bytes: Buffer, _encoding, next) {
      total += bytes.length;
      if (total > limit) return next(new Error("Too large"));
      hash?.update(bytes);
      next(null, bytes);
    },
  });
}

async function transfer(
  address: string,
  path: string,
  download: NonNullable<AcpEntry["download"]>,
  signal: AbortSignal,
  checking: () => void,
) {
  let url = new URL(address);
  for (let redirects = 0; redirects <= 5; redirects++) {
    if (url.protocol !== "https:" || url.username || url.password) break;
    const response = await fetch(url.href, {
      redirect: "manual",
      signal,
      headers: { "Accept-Encoding": "identity" },
    });
    if (response.status !== 200 || !response.body) {
      await response.body?.cancel();
      const next = response.headers.get("location");
      if (!next || ![301, 302, 303, 307, 308].includes(response.status)) break;
      url = new URL(next, url);
      continue;
    }
    if (Number(response.headers.get("content-length")) > maxAcpTransfer) {
      await response.body.cancel();
      fail("The program download is too large.");
    }
    const hash = createHash("sha256");
    await pipeline(
      Readable.fromWeb(response.body as NodeStream<Uint8Array>),
      bound(maxAcpTransfer, hash),
      createWriteStream(path, { flags: "wx", mode: 0o600 }),
      { signal },
    );
    checking();
    const bytes = statSync(path).size;
    if (
      !bytes ||
      (download.bytes !== undefined && bytes !== download.bytes) ||
      (download.sha256 && download.sha256 !== hash.digest("hex"))
    )
      fail("Download verification failed. Check the release and try again.");
    return bytes;
  }
  fail("Could not download this program over HTTPS. Try again later.");
}

function member(name: string, directory: boolean) {
  const clean = safeMember(directory ? name.replace(/\/$/, "") : name);
  if (!clean && !(directory && (name === "." || name === "./")))
    fail("The archive contains an unsafe path.");
  return clean;
}

async function zip(
  path: string,
  target: string,
  output: string,
  bytes: number,
  signal: AbortSignal,
) {
  const file = await open(path);
  try {
    const entries = await zipEntries(file, bytes);
    if (entries.length > maxEntries) fail("The archive contains too many files.");
    let selected = false;
    let total = 0;
    for (const entry of entries) {
      signal.throwIfAborted();
      const folder = entry.name.endsWith("/");
      const type = entry.mode & 0o170000;
      total += entry.size;
      if (total > expanded) fail("The expanded archive is too large.");
      if (type !== 0 && type !== (folder ? 0o040000 : 0o100000))
        fail("The archive contains a link or unsupported file.");
      const name = member(entry.name, folder);
      if (!name) continue;
      if (name === target) {
        if (folder || selected || !entry.size) fail("The program in the archive is ambiguous.");
        selected = true;
      }
      const to = join(output, name);
      if (folder) await mkdir(to, { recursive: true, mode: 0o700 });
      else await unpackFile(file, path, entry, to, signal);
    }
    if (!selected) fail("The archive does not contain the expected program.");
  } finally {
    await file.close();
  }
}

type TarDetails = { path?: string; size?: number };

function pax(data: Buffer, globalHeader: boolean, details: TarDetails) {
  let at = 0;
  while (at < data.length) {
    const space = data.indexOf(32, at);
    const length = data.toString("utf8", at, space);
    const end = at + Number(length);
    if (
      space < at ||
      !/^[1-9]\d*$/.test(length) ||
      end <= space + 2 ||
      end > data.length ||
      data[end - 1] !== 10
    )
      fail("The archive has invalid PAX metadata.");
    const pair = data.toString("utf8", space + 1, end - 1);
    const equals = pair.indexOf("=");
    if (equals <= 0) fail("The archive has invalid PAX metadata.");
    const key = pair.slice(0, equals);
    const value = pair.slice(equals + 1);
    if (
      key === "linkpath" ||
      key.startsWith("GNU.sparse.") ||
      (globalHeader && (key === "path" || key === "size"))
    )
      fail("The archive contains a link or unsupported file.");
    if (key === "path") details.path = value;
    if (key === "size") {
      if (!/^\d+$/.test(value)) fail("The archive has an invalid file size.");
      details.size = Number(value);
    }
    at = end;
  }
}

async function tar(path: string, target: string, output: string, signal: AbortSignal) {
  const file = await open(path);
  try {
    const { size } = await file.stat();
    const header = Buffer.alloc(512);
    const text = (from: number, length: number) =>
      header.toString("utf8", from, from + length).split("\0")[0]!;
    let details: TarDetails = {};
    let selected = false;
    let at = 0;
    let count = 0;
    while (at + 512 <= size) {
      signal.throwIfAborted();
      if ((await file.read(header, 0, 512, at)).bytesRead !== 512) break;
      if (header.every((b) => b === 0)) {
        if (selected) return;
        break;
      }
      const kind = text(156, 1);
      const length = text(124, 12).trim();
      if (++count > maxEntries || !/^[0-7]+$/.test(length))
        fail("The archive has invalid or excessive entries.");
      const start = at + 512;
      const bytes = Number.parseInt(length, 8);
      if (kind === "x" || kind === "g" || kind === "L") {
        if (bytes > 1024 * 1024 || !bytes) fail("The archive has invalid tar metadata.");
        const data = Buffer.alloc(bytes);
        if ((await file.read(data, 0, bytes, start)).bytesRead !== bytes)
          fail("The archive is incomplete.");
        if (kind === "L") details.path = data.toString("utf8").replace(/\0$/, "");
        else pax(data, kind === "g", details);
        at = start + Math.ceil(bytes / 512) * 512;
        continue;
      }
      const folder = kind === "5";
      if (kind !== "" && kind !== "0" && !folder)
        fail("The archive contains a link or unsupported file.");
      const prefix = text(257, 6) === "ustar" ? text(345, 155) : "";
      const name = member(details.path ?? (prefix ? prefix + "/" : "") + text(0, 100), folder);
      const amount = details.size ?? bytes;
      details = {};
      at = start + Math.ceil(amount / 512) * 512;
      if (at > size || (folder && amount)) fail("The archive has an invalid file size.");
      if (!name) continue;
      if (name === target) {
        if (selected || folder || !amount) fail("The program in the archive is ambiguous.");
        selected = true;
      }
      const to = join(output, name);
      await mkdir(folder ? to : dirname(to), { recursive: true, mode: 0o700 });
      if (folder) continue;
      const mode = Number.parseInt(text(100, 8), 8) & 0o111 ? 0o700 : 0o600;
      if (!amount) await writeFile(to, "", { flag: "wx", mode });
      else
        await pipeline(
          createReadStream(path, { start, end: start + amount - 1 }),
          createWriteStream(to, { flags: "wx", mode }),
          { signal },
        );
    }
    fail("The archive does not contain the expected program.");
  } finally {
    await file.close();
  }
}

async function bunzip(path: string, to: string, signal: AbortSignal) {
  const command = bzip2Program();
  if (!command) fail("Install bzip2 on this computer and try again.");
  const child = spawn(command, ["-dc", "--", path], {
    stdio: ["ignore", "pipe", "ignore"],
    env: {},
  });
  const closed = once(child, "close");
  try {
    await Promise.all([
      closed,
      pipeline(child.stdout, bound(expanded), createWriteStream(to, { flags: "wx", mode: 0o600 }), {
        signal,
      }),
    ]);
    if (child.exitCode !== 0) fail("Could not decompress the bzip2 archive.");
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill("SIGKILL");
      await closed;
    }
  }
}

const pending = ".pending-";

export function recoverDownloads(dir: string, installed: Set<string>) {
  const base = join(dir, "acp-programs");
  if (!existsSync(base)) return;
  for (const name of readdirSync(base)) {
    if (!/^\.pending-[a-f0-9-]{36}$/.test(name)) continue;
    const path = join(base, name.slice(pending.length));
    if (![...installed].some((folder) => folder === path || folder.startsWith(path + sep)))
      rmSync(path, { recursive: true, force: true });
    rmSync(join(base, name), { recursive: true, force: true });
  }
}

export class AcpDownload {
  #folder: string;
  #published: string;
  #moved = false;
  constructor(dir: string) {
    const base = join(dir, "acp-programs");
    makePrivateFolder(base);
    const id = randomUUID();
    this.#folder = join(base, pending + id);
    this.#published = join(base, id);
    mkdirSync(this.#folder, { mode: 0o700 });
  }

  async prepare(entry: AcpEntry, address: string, signal: AbortSignal, checking: () => void) {
    const path = join(this.#folder, "download");
    const target = safeMember(entry.command);
    if (!target || !entry.download) fail("Check this release in the registry again.");
    const program = join(this.#folder, "program");
    mkdirSync(program, { mode: 0o700 });
    const output = join(program, target);
    const format = distributionFormat(address);
    if (!format) fail("This computer cannot unpack this release.");
    const bytes = await transfer(address, path, entry.download, signal, checking);
    if (format === "zip") await zip(path, target, program, bytes, signal);
    else {
      const plain = format === "raw" || format === "tar" ? path : join(this.#folder, "expanded");
      if (format === "tbz") await bunzip(path, plain, signal);
      else if (format === "tgz" || format === "gz")
        await pipeline(
          createReadStream(path),
          createGunzip(),
          bound(expanded),
          createWriteStream(plain, { flags: "wx", mode: 0o600 }),
          { signal },
        );
      if (format === "raw" || format === "gz") {
        await mkdir(dirname(output), { recursive: true, mode: 0o700 });
        renameSync(plain, output);
      } else await tar(plain, target, program, signal);
    }
    signal.throwIfAborted();
    chmodSync(output, 0o700);
    return output;
  }
  publish(command: string) {
    const program = join(this.#folder, "program");
    renameSync(program, this.#published);
    this.#moved = true;
    return join(this.#published, relative(program, command));
  }
  finish(saved: boolean) {
    if (!saved && this.#moved) rmSync(this.#published, { recursive: true, force: true });
    rmSync(this.#folder, { recursive: true, force: true });
  }
}
