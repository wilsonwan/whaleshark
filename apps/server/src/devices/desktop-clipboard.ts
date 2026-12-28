import { connect, type Socket } from "node:net";
import { readExactly } from "./adb.ts";
import { atomRequest, openX, request, words } from "./desktop-x11.ts";

/** X11 selections have no storage. Own the restored text until another client copies or X closes. */
export function keepClipboard(path: string, cookie: Buffer, text: string) {
  const socket = connect(path);
  socket.on("error", () => socket.destroy());
  socket.setTimeout(2000, () => socket.destroy());
  void own(socket, cookie, text).catch(() => socket.destroy());
}

async function own(socket: Socket, cookie: Buffer, text: string) {
  const x = await openX(socket, cookie);
  if (!x) return socket.destroy();
  const { firstId: window, root } = x;
  const atom = async (name: string) => {
    socket.write(atomRequest(name));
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
      const limit = x.maxRequest * 4 - 24;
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
