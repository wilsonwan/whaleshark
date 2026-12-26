import { connect, type Socket } from "node:net";
import { readExactly } from "./adb.ts";

const padded = (n: number) => Math.ceil(n / 4) * 4;
function words(...values: number[]) {
  const bytes = Buffer.alloc(values.length * 4);
  values.forEach((value, i) => bytes.writeUInt32BE(value, i * 4));
  return bytes;
}

function request(opcode: number, fields: number[], data = Buffer.alloc(0), mode = 0) {
  const body = words(...fields);
  const bytes = Buffer.alloc(4 + body.length + padded(data.length));
  bytes.set([opcode, mode]);
  bytes.writeUInt16BE(bytes.length / 4, 2);
  bytes.set(body, 4);
  bytes.set(data, 4 + body.length);
  return bytes;
}

/** X11 selections have no storage. Own the restored text until another client copies or X closes. */
export function keepClipboard(path: string, cookie: Buffer, text: string) {
  const socket = connect(path);
  socket.on("error", () => socket.destroy());
  socket.setTimeout(2000, () => socket.destroy());
  void own(socket, cookie, text).catch(() => socket.destroy());
}

async function own(socket: Socket, cookie: Buffer, text: string) {
  const protocol = Buffer.from("MIT-MAGIC-COOKIE-1");
  socket.write(
    Buffer.concat([
      Buffer.of(66, 0, 0, 11, 0, 0, 0, protocol.length, 0, cookie.length, 0, 0),
      protocol,
      Buffer.alloc(padded(protocol.length) - protocol.length),
      cookie,
    ]),
  );
  const hello = await readExactly(socket, 8);
  if (hello[0] !== 1) return socket.destroy();
  const setup = await readExactly(socket, hello.readUInt16BE(6) * 4);
  const window = setup.readUInt32BE(4);
  const root = setup.readUInt32BE(32 + padded(setup.readUInt16BE(16)) + 8 * setup[21]!);
  const atom = async (name: string) => {
    socket.write(request(16, [name.length << 16], Buffer.from(name)));
    return (await readExactly(socket, 32)).readUInt32BE(8);
  };
  const clipboard = await atom("CLIPBOARD"),
    targets = await atom("TARGETS"),
    utf8 = await atom("UTF8_STRING");
  socket.write(request(1, [window, root, 0, 0x10001, 2, 0, 0]));
  socket.write(request(22, [window, clipboard, 0]));
  socket.setTimeout(0);
  const data = Buffer.from(text);
  for (;;) {
    const event = await readExactly(socket, 32);
    if (event[0] === 29) return socket.destroy();
    if (event[0] !== 30) continue;
    const time = event.readUInt32BE(4),
      client = event.readUInt32BE(12),
      target = event.readUInt32BE(20);
    let property = event.readUInt32BE(24) || target;
    if (target === targets)
      socket.write(request(18, [client, property, 4, 32 << 24, 2], words(targets, utf8)));
    else if (target === utf8) {
      const limit = setup.readUInt16BE(18) * 4 - 24;
      if (limit <= 0) return socket.destroy();
      for (let offset = 0; offset < data.length; offset += limit) {
        const part = data.subarray(offset, offset + limit);
        socket.write(
          request(18, [client, property, utf8, 8 << 24, part.length], part, offset ? 2 : 0),
        );
      }
    } else property = 0;
    socket.write(
      request(25, [client, 0, 31 << 24, time, client, clipboard, target, property, 0, 0]),
    );
  }
}
