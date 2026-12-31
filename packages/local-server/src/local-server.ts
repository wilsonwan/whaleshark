import { randomBytes } from "node:crypto";
import type { Server, Socket } from "node:net";
import { posix, win32 } from "node:path";
import { hostPathKind } from "../../protocol/src/host-paths.ts";
import { exchange } from "./authentication.ts";
import { errorCode, failure, type LocalSystem } from "./system.ts";

export { errorCode, localSystem, type LocalSystem } from "./system.ts";

export const socketFileName = "server.sock";
/** Unix socket paths have 108 bytes including the terminator on Linux. */
export const maxSocketPathBytes = 107;
const pipePrefix = String.raw`\\.\pipe\whaleshark-server-`;
const exchangeMs = 5000;
const maxPending = 64;

export function endpointPath(folder: string, platform: NodeJS.Platform) {
  return platform === "win32"
    ? win32.join(folder, "server.pipe.json")
    : posix.join(folder, socketFileName);
}

function discovery(system: LocalSystem, path: string) {
  const { text, id } = system.files.read(path);
  if (Buffer.byteLength(text) > 512) throw failure("EINVAL");
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw failure("EINVAL");
  }
  // JSON.parse keeps only the last duplicate key. No valid field contains a colon.
  if (
    !value ||
    typeof value !== "object" ||
    Object.keys(value).length !== 3 ||
    text.split(":").length !== 4 ||
    !("version" in value) ||
    value.version !== 1 ||
    !("pipe" in value) ||
    typeof value.pipe !== "string" ||
    !value.pipe.startsWith(pipePrefix) ||
    !/^[a-f0-9]{32}$/.test(value.pipe.slice(pipePrefix.length)) ||
    !("token" in value) ||
    typeof value.token !== "string" ||
    !/^[a-f0-9]{64}$/.test(value.token)
  )
    throw failure("EINVAL");
  return { id, pipe: value.pipe, token: value.token };
}

/** A new lookup on every attempt. The deadline is in milliseconds from the start of the call. */
export async function connectLocalServer(
  dataDir: string,
  system: LocalSystem,
  {
    signal = new AbortController().signal,
    timeoutMs,
  }: { signal?: AbortSignal; timeoutMs?: number } = {},
): Promise<Socket> {
  const start = performance.now();
  const windows = system.platform === "win32";
  if (signal.aborted) throw failure("ECANCELED");
  if (windows && hostPathKind(dataDir) !== "drive") throw failure("EINVAL");
  let real: string;
  try {
    real = system.realpath(dataDir);
  } catch (error) {
    if (
      !windows &&
      errorCode(error) === "ENOENT" &&
      Buffer.byteLength(endpointPath(dataDir, system.platform)) > maxSocketPathBytes
    )
      throw failure("ENAMETOOLONG");
    throw failure(errorCode(error));
  }
  if (windows && hostPathKind(real) !== "drive") throw failure("EINVAL");
  const path = endpointPath(real, system.platform);
  if (!windows && Buffer.byteLength(path) > maxSocketPathBytes) throw failure("ENAMETOOLONG");
  try {
    const record = windows ? discovery(system, path) : undefined;
    const remaining = (timeoutMs ?? Infinity) - (performance.now() - start);
    if (remaining <= 0) throw failure("ETIMEDOUT");
    const socket = system.connect(record?.pipe ?? path);
    return exchange(
      socket,
      "client",
      record?.token,
      signal,
      windows ? Math.min(exchangeMs, remaining) : remaining,
    );
  } catch (error) {
    throw failure(errorCode(error));
  }
}

function previous(system: LocalSystem, path: string) {
  try {
    return discovery(system, path);
  } catch (error) {
    if (errorCode(error) !== "ENOENT") throw error;
    return undefined;
  }
}

async function publish(system: LocalSystem, path: string, text: string) {
  const before = previous(system, path);
  const temp = path + "." + randomBytes(16).toString("hex") + ".tmp";
  const id = system.files.write(temp, text);
  try {
    for (let attempt = 0; ; attempt++) {
      const current = previous(system, path);
      if (
        current?.id !== before?.id ||
        current?.pipe !== before?.pipe ||
        current?.token !== before?.token
      )
        throw failure("EINVAL");
      try {
        system.files.rename(temp, path);
        return id;
      } catch (error) {
        if (attempt >= 4 || !["EBUSY", "EPERM", "EACCES"].includes(errorCode(error))) throw error;
        await new Promise<void>((resolve) => setTimeout(resolve, 25 * (attempt + 1)));
      }
    }
  } catch (error) {
    if (previous(system, temp)?.id === id) system.files.remove(temp);
    throw error;
  }
}

/** The caller holds the folder's lock and has verified its private permissions. */
export async function listenWindows(
  realDataDir: string,
  system: LocalSystem,
  accept: (socket: Socket) => void,
) {
  if (system.platform !== "win32" || hostPathKind(realDataDir) !== "drive") throw failure("EINVAL");
  const path = endpointPath(realDataDir, system.platform);
  const pipe = pipePrefix + randomBytes(16).toString("hex");
  const token = randomBytes(32).toString("hex");
  const pending = new Set<AbortController>();
  let closed = false;
  function authenticate(socket: Socket) {
    if (closed || pending.size >= maxPending) return void socket.destroy();
    const controller = new AbortController();
    pending.add(controller);
    void exchange(socket, "server", token, controller.signal, exchangeMs).then(
      () => {
        pending.delete(controller);
        if (closed) socket.destroy();
        else accept(socket);
      },
      (error: unknown) => {
        pending.delete(controller);
        if (errorCode(error) !== "ECANCELED") socket.destroy();
      },
    );
  }
  let server: Server;
  try {
    server = await system.listen(pipe, authenticate);
  } catch (error) {
    throw failure(errorCode(error));
  }
  function stop() {
    closed = true;
    server.close();
    for (const controller of pending) controller.abort();
    pending.clear();
  }
  let id: string;
  try {
    id = await publish(system, path, JSON.stringify({ version: 1, pipe, token }));
  } catch (error) {
    stop();
    throw failure(errorCode(error));
  }
  function isOurs() {
    try {
      const current = discovery(system, path);
      return current.id === id && current.pipe === pipe && current.token === token;
    } catch (error) {
      if (["ENOENT", "ENOTDIR", "EINVAL"].includes(errorCode(error))) return false;
      throw error;
    }
  }
  return {
    isOurs,
    close() {
      if (closed) return;
      stop();
      if (isOurs()) system.files.remove(path);
    },
  };
}
