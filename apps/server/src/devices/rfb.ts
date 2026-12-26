import { connect, type Socket } from "node:net";
import { readExactly } from "./adb.ts";
import type { Photo } from "./platform.ts";

const greeting = "RFB 003.008\n";
const extendedMouseButtons = -316;
const resize = -223;
const clipboard = -1063131698;
const maxPixels = 3840 * 2160;

function screen(width: number, height: number): Photo {
  if (!width || !height || width * height > maxPixels) throw new Error("Unsupported desktop size");
  return { width, height, pixels: Buffer.alloc(width * height * 4) };
}

export async function openRfb(path: string) {
  const socket = connect(path);
  socket.on("error", () => socket.destroy());
  socket.setTimeout(5000, () => socket.destroy());
  try {
    const read = (n: number) => readExactly(socket, n);
    if ((await read(12)).toString() !== greeting) throw new Error("Expected RFB 3.8");
    socket.write(greeting);
    if (!(await read((await read(1))[0]!)).includes(1))
      throw new Error("Unexpected RFB security type");
    socket.write(Buffer.of(1));
    if ((await read(4)).readUInt32BE()) throw new Error("RFB refused the connection");
    socket.write(Buffer.of(1));
    const header = await read(24);
    const name = header.readUInt32BE(20);
    if (name > 65536) throw new Error("Invalid desktop name");
    await read(name);
    const initial = screen(header.readUInt16BE(), header.readUInt16BE(2));
    socket.write(Buffer.of(0, 0, 0, 0, 32, 24, 0, 1, 0, 255, 0, 255, 0, 255, 0, 8, 16, 0, 0, 0));
    const encodings = Buffer.alloc(20);
    encodings.set([2, 0, 0, 4]);
    encodings.writeInt32BE(resize, 8);
    encodings.writeInt32BE(clipboard, 12);
    encodings.writeInt32BE(extendedMouseButtons, 16);
    socket.write(encodings);
    socket.setTimeout(0);
    return { socket, initial };
  } catch (error) {
    socket.destroy();
    throw error;
  }
}

export function request(socket: Socket, photo: Photo, incremental: boolean) {
  const message = Buffer.alloc(10);
  message.set([3, Number(incremental)]);
  message.writeUInt16BE(photo.width, 6);
  message.writeUInt16BE(photo.height, 8);
  socket.write(message);
}

export async function readRfb(
  socket: Socket,
  initial: Photo,
  update: (photo: Photo, changed: boolean, resized: boolean) => void | "done",
  cut: (data: Buffer, extended: boolean) => void,
  enableButtons?: () => void,
) {
  let photo = initial;
  const read = (n: number) => readExactly(socket, n);
  for (;;) {
    const type = (await read(1))[0];
    if (type === 2) continue;
    if (type === 3) {
      const length = (await read(7)).readInt32BE(3);
      if (Math.abs(length) > 4 * 1024 * 1024) throw new Error("Desktop clipboard too large");
      cut(await read(Math.abs(length)), length < 0);
      continue;
    }
    if (type !== 0) throw new Error("Unknown RFB message");
    const count = (await read(3)).readUInt16BE(1);
    let buttonsOnly = count > 0;
    let changed = false;
    let resized = false;
    for (let i = 0; i < count; i++) {
      const rect = await read(12);
      const x = rect.readUInt16BE(),
        y = rect.readUInt16BE(2),
        width = rect.readUInt16BE(4),
        height = rect.readUInt16BE(6);
      const encoding = rect.readInt32BE(8);
      if (encoding === extendedMouseButtons) {
        enableButtons?.();
        continue;
      }
      buttonsOnly = false;
      if (encoding === resize) {
        photo = screen(width, height);
        resized = true;
        continue;
      }
      if (encoding !== 0 || x + width > photo.width || y + height > photo.height)
        throw new Error("Invalid desktop rectangle");
      const bytes = await read(width * height * 4);
      // RFB leaves the fourth byte of a 24-bit colour in a 32-bit pixel unspecified.
      for (let i = 3; i < bytes.length; i += 4) bytes[i] = 0;
      for (let row = 0; row < height; row++) {
        const start = ((y + row) * photo.width + x) * 4;
        const line = bytes.subarray(row * width * 4, (row + 1) * width * 4);
        if (!changed && !line.equals(photo.pixels.subarray(start, start + line.length)))
          changed = true;
        photo.pixels.set(line, start);
      }
    }
    if (!buttonsOnly && update(photo, changed, resized) === "done") return photo;
  }
}

export async function desktopPhoto(path: string, signal: AbortSignal): Promise<Photo> {
  signal.throwIfAborted();
  const { socket, initial } = await openRfb(path);
  const stop = () => socket.destroy();
  const until = AbortSignal.any([signal, AbortSignal.timeout(5000)]);
  until.addEventListener("abort", stop, { once: true });
  try {
    until.throwIfAborted();
    request(socket, initial, false);
    return await readRfb(
      socket,
      initial,
      (photo, _changed, resized) => {
        if (!resized) return "done";
        request(socket, photo, false);
      },
      () => {},
    );
  } finally {
    until.removeEventListener("abort", stop);
    socket.destroy();
  }
}
