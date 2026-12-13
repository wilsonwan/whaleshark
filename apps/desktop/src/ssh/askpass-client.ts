import { isRecord } from "../record.ts";
import type { Duplex } from "node:stream";
import { posix } from "node:path";
import { isAskpassPipe, questionExpired, questionTimeoutMs } from "./askpass-protocol.ts";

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
    !path ||
    (os === "win32" ? !isAskpassPipe(path) : !posix.isAbsolute(path)) ||
    Buffer.byteLength(path) > 90 ||
    !token ||
    !/^[a-f0-9]{64}$/.test(token) ||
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
