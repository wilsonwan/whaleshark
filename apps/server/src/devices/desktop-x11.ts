import type { Socket } from "node:net";
import { readExactly } from "./adb.ts";

const padded = (n: number) => Math.ceil(n / 4) * 4;

export function words(...values: number[]) {
  const bytes = Buffer.alloc(values.length * 4);
  values.forEach((value, i) => bytes.writeUInt32BE(value, i * 4));
  return bytes;
}

export function request(opcode: number, fields: number[], data = Buffer.alloc(0), mode = 0) {
  const body = words(...fields);
  const bytes = Buffer.alloc(4 + body.length + padded(data.length));
  bytes.set([opcode, mode]);
  bytes.writeUInt16BE(bytes.length / 4, 2);
  bytes.set(body, 4);
  bytes.set(data, 4 + body.length);
  return bytes;
}

export const atomRequest = (name: string) => request(16, [name.length << 16], Buffer.from(name));

/** Signs in to an X server. Undefined when it refuses. */
export async function openX(socket: Socket, cookie: Buffer) {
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
  if (hello[0] !== 1) return;
  const setup = await readExactly(socket, hello.readUInt16BE(6) * 4);
  return {
    /** The first id that this client may give to something it makes. */
    firstId: setup.readUInt32BE(4),
    root: setup.readUInt32BE(32 + padded(setup.readUInt16BE(16)) + 8 * setup[21]!),
    /** The size of the largest request, in units of 4 bytes. */
    maxRequest: setup.readUInt16BE(18),
  };
}
