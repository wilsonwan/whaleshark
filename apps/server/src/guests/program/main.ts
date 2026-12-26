import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { join } from "node:path";
import { Hooks } from "./hooks.ts";
import { Known } from "./known.ts";
import { Links } from "./links.ts";
import { GuestSocket, type Arrival } from "./socket.ts";
import { Web } from "./web.ts";
import {
  BadFrame,
  connectionsOfOne,
  connectionsOfWide,
  controlFrame,
  dataFrame,
  Frames,
  keptConnections,
  maxConnections,
  maxOrderBytes,
  type Answer,
  type Order,
  type Proof,
} from "./wire.ts";

const reportMs = 1000;
const folder = import.meta.dirname;
const read = (name: string) => readFileSync(join(folder, name), "utf8");

const tell = (answer: Answer) => void process.stdout.write(controlFrame(answer));

const codeOf = (error: unknown) =>
  error instanceof Error && "code" in error && typeof error.code === "string"
    ? error.code
    : "unknown";

function attempt(act: () => unknown): string {
  try {
    act();
    return "worked";
  } catch (error) {
    return codeOf(error);
  }
}

function attemptConnect(port: number): Promise<string> {
  return new Promise((resolve) => {
    try {
      const socket = connect(port, "127.0.0.1");
      socket.on("connect", () => resolve("worked"));
      socket.on("error", (error) => resolve(codeOf(error)));
    } catch (error) {
      resolve(codeOf(error));
    }
  });
}

/** Tries everything that must be refused. Only `own` may still work before the last limits. */
async function prove(home: string, port: number): Promise<Proof> {
  return {
    read: attempt(() => readFileSync("/etc/passwd")),
    list: attempt(() => readdirSync(home)),
    write: attempt(() => writeFileSync("try", "")),
    run: attempt(() => {
      const { error } = spawnSync("/bin/true");
      if (error) throw error;
    }),
    connect: await attemptConnect(port),
    own: attempt(() => readFileSync(import.meta.filename)),
  };
}

const links = new Links();
const known = new Known();
const web = new Web({
  pages: new Map([
    ["/", read("index.html")],
    ["/page.css", read("page.css")],
    ["/page.mjs", read("page.mjs")],
    ["/markdown.mjs", read("markdown.mjs")],
  ]),
  links,
  welcome(link, socket) {
    known.add(socket.address, link.id);
    mark(socket.address, true);
    if (!socket.link) tell({ kind: "guest", connection: socket.connection, link: link.id });
  },
  tell,
});
let hooks: Hooks | undefined;
const sockets = new Map<number, GuestSocket>();
function mark(address: string, guest: boolean): void {
  for (const socket of sockets.values()) if (socket.address === address) socket.guest = guest;
}
/** Bytes of guests wait here and not in the pipe, so that every other answer passes them. */
let waiting: { connection: number; frame: Buffer }[] = [];
function pass(connection: number, frame: Buffer): void {
  if (waiting.length || process.stdout.writableNeedDrain) waiting.push({ connection, frame });
  else process.stdout.write(frame);
}
process.stdout.on("drain", () => {
  while (waiting.length && !process.stdout.writableNeedDrain)
    process.stdout.write((waiting.shift() as { frame: Buffer }).frame);
});
const line = {
  data: (connection: number, bytes: Uint8Array) => pass(connection, dataFrame(connection, bytes)),
  close(connection: number, isWhole: boolean) {
    sockets.delete(connection);
    if (!isWhole) waiting = waiting.filter((each) => each.connection !== connection);
    pass(connection, controlFrame({ kind: "close", connection }));
  },
};

/**
 * Leaves a place among these connections by ending the oldest without a key. One whose key came is
 * ended only for its own address, and only while it does nothing. False when nobody can go.
 */
function makeRoom(most: number, { address, guest }: Arrival, isOf: (one: GuestSocket) => boolean) {
  const all = [...sockets.values()].filter((one) => !one.own && isOf(one));
  if (all.length < most) return true;
  const one =
    all.find((other) => !other.link && (guest || !other.guest)) ??
    all.find((other) => other.address === address && !other.answering);
  one?.destroy();
  return one !== undefined;
}

function open(given: Arrival): void {
  const guest = given.guest || known.has(given.address);
  const arrival = { ...given, guest };
  const { address, wide } = arrival;
  const places = guest ? keptConnections : maxConnections - keptConnections;
  if (
    !given.own &&
    (!makeRoom(hooks ? 4 : connectionsOfOne, arrival, (one) => one.address === address) ||
      (wide !== undefined && !makeRoom(connectionsOfWide, arrival, (one) => one.wide === wide)) ||
      !makeRoom(places, arrival, (one) => one.guest === guest))
  )
    return line.close(arrival.connection, true);
  const socket = new GuestSocket(arrival, line);
  sockets.set(arrival.connection, socket);
  (hooks ?? web).connect(socket);
}

function follow(order: Order): void {
  switch (order.kind) {
    case "prove":
      void prove(order.home, order.port).then((proof) => tell({ kind: "proof", proof }));
      return;
    case "begin":
      if (order.hooks) hooks = new Hooks(order.hooks, tell);
      web.allow(order.origins);
      tell({ kind: "up" });
      return;
    case "allow":
      web.allow(order.origins);
      return;
    case "number":
      (hooks ?? web).expect(order.ask, order.word);
      return;
    case "link":
      links.set(order.link);
      return;
    case "opened":
      links.get(order.link)?.opening?.settle(order.ok);
      return;
    case "title": {
      const link = links.get(order.link);
      if (link) link.title = order.title;
      link?.tell({ kind: "title", title: order.title });
      return;
    }
    case "copy":
      links.get(order.link)?.startOver(order.copy);
      return;
    case "copied":
      links.get(order.link)?.restart();
      return;
    case "away": {
      const link = links.get(order.link);
      if (link) link.away = order.away;
      link?.tell({ kind: "away", away: order.away });
      return;
    }
    case "items":
      links.get(order.link)?.put(order.items, order.first);
      return;
    case "stop":
      links.stop(order.link);
      for (const address of known.end(order.link)) mark(address, false);
      tell({ kind: "stopped", link: order.link });
      return;
    case "suggested":
      links.get(order.link)?.suggesting?.(order.answer);
      return;
    case "open":
      open(order);
      return;
    case "close":
      sockets.get(order.connection)?.destroy();
      return;
    case "sent":
      sockets.get(order.connection)?.sent(order.bytes);
      return;
    case "result":
      hooks?.result(order.connection, order.status);
      return;
    case "ping":
      tell({ kind: "pong", n: order.n });
      return;
  }
}

const frames = new Frames(
  {
    control: (message) => follow(message as Order),
    data: (connection, bytes) => sockets.get(connection)?.arrived(Buffer.from(bytes)),
  },
  maxOrderBytes,
);
process.stdin.on("data", (chunk: Buffer) => {
  try {
    frames.feed(chunk);
  } catch (error) {
    if (!(error instanceof BadFrame)) throw error;
    process.exit(1);
  }
});
process.stdin.on("end", () => process.exit(0));
process.stdout.on("error", () => process.exit(0));
setInterval(() => web.report(), reportMs);
tell({ kind: "ready", pid: process.pid });
