import { isRecord } from "../record.ts";
import type { Duplex } from "node:stream";
import { posix } from "node:path";
import {
  isAskpassPipe,
  leadArguments,
  questionExpired,
  questionTimeoutMs,
} from "./askpass-protocol.ts";

function answer(bytes: Buffer): string | undefined {
  try {
    const reply: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    if (!isRecord(reply)) return;
    const value = reply.answer;
    if (
      Object.keys(reply).length === 1 &&
      typeof value === "string" &&
      !/\p{Cs}|[\0\r\n]/u.test(value) &&
      Buffer.byteLength(value) <= 1022
    )
      return value;
  } catch {
    return;
  }
}
function isWayToApp(
  path: string | undefined,
  token: string | undefined,
  os: NodeJS.Platform,
): path is string {
  return (
    !!path &&
    (os === "win32" ? isAskpassPipe(path) : posix.isAbsolute(path)) &&
    Buffer.byteLength(path) <= 90 &&
    !!token &&
    /^[a-f0-9]{64}$/.test(token)
  );
}

export const isLead = (args: readonly string[]) =>
  args.length === leadArguments.length && leadArguments.every((one, index) => args[index] === one);

/** The stream that the app leads to a computer, or undefined when the app did not start this. */
export function lead<T extends Duplex>(
  env: NodeJS.ProcessEnv,
  os: NodeJS.Platform,
  connect: (path: string) => T,
): T | undefined {
  const { WHALESHARK_LEAD_SOCKET: path, WHALESHARK_LEAD_TOKEN: token } = env;
  if (!isWayToApp(path, token, os)) return;
  const socket = connect(path);
  socket.write(JSON.stringify({ token, lead: true }) + "\n");
  return socket;
}

export async function ask(
  env: NodeJS.ProcessEnv,
  args: string[],
  os: NodeJS.Platform,
  connect: (path: string) => Duplex & { unref?(): void },
): Promise<string | undefined> {
  const {
    WHALESHARK_ASKPASS_SOCKET: path,
    WHALESHARK_ASKPASS_TOKEN: token,
    SSH_ASKPASS_PROMPT: kind,
  } = env;
  const [prompt] = args;
  if (
    !isWayToApp(path, token, os) ||
    (kind !== undefined && kind !== "confirm" && kind !== "none") ||
    args.length !== 1 ||
    !prompt ||
    Buffer.byteLength(prompt) > 4096
  )
    return;
  const line = JSON.stringify({ token, prompt, kind }) + "\n";
  if (Buffer.byteLength(line) > 8192) return;
  return new Promise((resolve) => {
    const socket = connect(path);
    const timer = setTimeout(() => {
      socket.unref?.();
      socket.removeAllListeners("data");
      socket.end(questionExpired, () => finish());
    }, questionTimeoutMs);
    function finish(value?: string) {
      clearTimeout(timer);
      socket.destroy();
      resolve(value);
    }
    socket.on("error", () => finish());
    socket.once("end", () => finish());
    socket.once("close", () => finish());
    let bytes: Buffer = Buffer.alloc(0);
    socket.on("data", (chunk: Buffer) => {
      if (bytes.length + chunk.length > 4096) return finish();
      bytes = Buffer.concat([bytes, chunk]);
      const newline = bytes.indexOf(10);
      if (newline < 0) {
        if (bytes.length === 4096) finish();
        return;
      }
      finish(newline === bytes.length - 1 ? answer(bytes) : undefined);
    });
    socket.write(line);
  });
}
