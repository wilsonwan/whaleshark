import { connect, type Socket } from "node:net";
import { readExactly } from "./adb.ts";
import { atomRequest, openX, request } from "./desktop-x11.ts";

const answerMs = 2_000;
const lookEveryMs = 100;

const structureEvents = 0x80000;
const propertyEvents = 0x400000;
const destroyed = 17;
const unmapped = 18;
const mapped = 19;
const propertyChanged = 28;
const drawable = 1;
const viewable = 2;

/**
 * Calls `changed` at first and after each change: whether any program has a window open, also a
 * minimised one, or undefined when that cannot be told. The X server reports its windows by itself,
 * so nothing runs while they stay as they are.
 */
export function watchWindows(
  path: string,
  cookie: Buffer,
  changed: (areOpen: boolean | undefined) => void,
): () => void {
  const socket = connect(path);
  let isStopped = false;
  let last: { areOpen: boolean | undefined } | undefined;
  const tell = (areOpen: boolean | undefined) => {
    if (isStopped || (last && last.areOpen === areOpen)) return;
    last = { areOpen };
    changed(areOpen);
  };
  const stop = () => {
    isStopped = true;
    socket.destroy();
  };
  const fail = () => {
    tell(undefined);
    stop();
  };
  socket.on("error", fail);
  socket.setTimeout(answerMs, fail);
  follow(socket, cookie, tell).catch(fail);
  return stop;
}

async function follow(
  socket: Socket,
  cookie: Buffer,
  tell: (areOpen: boolean | undefined) => void,
) {
  const x = await openX(socket, cookie);
  if (!x) throw new Error("The X server refused the connection");
  const { root } = x;
  const waiting = new Map<number, (reply: Buffer | undefined) => void>();
  let sent = 0;
  const send = (bytes: Buffer) => {
    socket.write(bytes);
    sent = (sent + 1) & 0xffff;
  };
  /** Undefined when the X server answers with an error, as for a window that has closed. */
  const ask = (bytes: Buffer) => {
    send(bytes);
    return new Promise<Buffer | undefined>((resolve) => waiting.set(sent, resolve));
  };

  const isVisible = async (window: number, screen: Buffer) => {
    const [attributes, place] = await Promise.all([
      ask(request(3, [window])),
      ask(request(14, [window])),
    ]);
    if (!attributes || !place) return false;
    if (attributes.readUInt16BE(12) !== drawable || attributes[26] !== viewable) return false;
    const [left, top] = [place.readInt16BE(12), place.readInt16BE(14)];
    const [width, height] = [place.readUInt16BE(16), place.readUInt16BE(18)];
    return (
      width > 1 &&
      height > 1 &&
      left + width > 0 &&
      top + height > 0 &&
      left < screen.readUInt16BE(16) &&
      top < screen.readUInt16BE(18)
    );
  };
  const areOpen = async () => {
    const list = await ask(request(20, [root, clients, 0, 0, 1]));
    if (list?.readUInt32BE(16)) return true;
    // Menus and some full-screen programs open windows that the window manager does not list.
    const [tree, screen] = await Promise.all([ask(request(15, [root])), ask(request(14, [root]))]);
    if (!tree || !screen) return;
    const windows = Array.from({ length: tree.readUInt16BE(16) }, (_, i) =>
      tree.readUInt32BE(32 + i * 4),
    );
    const visible = await Promise.all(windows.map((window) => isVisible(window, screen)));
    if (visible.includes(true)) return true;
    return list?.readUInt32BE(8) ? false : undefined;
  };

  let looks = Promise.resolve();
  let timer: NodeJS.Timeout | undefined;
  const look = () => {
    timer = undefined;
    looks = looks.then(async () => {
      socket.setTimeout(answerMs);
      tell(await areOpen());
      socket.setTimeout(0);
    });
  };
  const read = async () => {
    for (;;) {
      const head = await readExactly(socket, 32);
      const kind = head[0]! & 0x7f;
      if (kind > 1) {
        const isNews =
          kind === propertyChanged
            ? head.readUInt32BE(8) === clients
            : [destroyed, unmapped, mapped].includes(kind);
        if (isNews) timer ??= setTimeout(look, lookEveryMs);
        continue;
      }
      const rest = await readExactly(socket, kind ? head.readUInt32BE(4) * 4 : 0);
      const number = head.readUInt16BE(2);
      waiting.get(number)?.(kind ? Buffer.concat([head, rest]) : undefined);
      waiting.delete(number);
    }
  };

  let clients = 0;
  const reading = read();
  try {
    send(request(2, [root, 0x800, structureEvents | propertyEvents]));
    const atom = ask(atomRequest("_NET_CLIENT_LIST")).then((reply) => {
      if (!reply) throw new Error("The X server gave no atom");
      clients = reply.readUInt32BE(8);
      look();
    });
    await Promise.all([atom, reading]);
  } finally {
    clearTimeout(timer);
  }
}
