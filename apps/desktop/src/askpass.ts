import { connect } from "node:net";
import { isAbsolute } from "node:path";

function fail(): never {
  process.exit(1);
}

function ask() {
  const {
    WHALESHARK_ASKPASS_SOCKET: path,
    WHALESHARK_ASKPASS_TOKEN: token,
    SSH_ASKPASS_PROMPT: kind,
  } = process.env;
  const prompt = process.argv[2];
  if (
    !path ||
    !isAbsolute(path) ||
    Buffer.byteLength(path) > 90 ||
    !token ||
    !/^[a-f0-9]{64}$/.test(token) ||
    (kind !== undefined && kind !== "confirm" && kind !== "none") ||
    process.argv.length !== 3 ||
    !prompt ||
    Buffer.byteLength(prompt) > 4096
  )
    fail();
  const line = JSON.stringify({ token, prompt, kind }) + "\n";
  if (Buffer.byteLength(line) > 8192) fail();

  const socket = connect(path);
  const timer = setTimeout(fail, 600_000);
  socket.on("error", fail);
  socket.on("end", fail);
  socket.once("connect", () => socket.write(line));
  let bytes: Buffer = Buffer.alloc(0);
  socket.on("data", (chunk: Buffer) => {
    if (bytes.length + chunk.length > 4096) fail();
    bytes = Buffer.concat([bytes, chunk]);
    const newline = bytes.indexOf(10);
    if (newline < 0) {
      if (bytes.length === 4096) fail();
      return;
    }
    if (newline !== bytes.length - 1) fail();
    try {
      const reply = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
      const value: unknown = reply.answer;
      if (
        Object.keys(reply).length !== 1 ||
        typeof value !== "string" ||
        /\p{Cs}/u.test(value) ||
        Buffer.byteLength(value) > 1022 ||
        /[\0\r\n]/.test(value)
      )
        fail();
      clearTimeout(timer);
      socket.destroy();
      process.stdout.on("error", fail);
      process.stdout.write(value + "\n", (error) => process.exit(error ? 1 : 0));
    } catch {
      fail();
    }
  });
}

try {
  ask();
} catch {
  fail();
}
